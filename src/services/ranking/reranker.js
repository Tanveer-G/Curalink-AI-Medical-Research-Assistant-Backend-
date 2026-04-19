/**
 * reranker.js — Hybrid Semantic + Heuristic Reranker
 *
 * Upgrades the heuristic-only ranking with semantic similarity when
 * Supabase pgvector is configured. Falls back to heuristic order when
 * Supabase is unavailable — zero breaking changes.
 *
 * Blending strategy (configurable via SEMANTIC_BLEND_WEIGHT env var):
 *   finalScore = (semanticScore × blendWeight) + (heuristicScore × (1 - blendWeight))
 *   Default blend: 60% semantic, 40% heuristic
 *
 * Pipeline:
 *   1. Embed the user query via HuggingFace sentence-transformers
 *   2. Store/upsert top-K document embeddings to Supabase (async, non-blocking)
 *   3. Run cosine similarity RPC against stored embeddings
 *   4. Blend semantic scores with existing heuristic rankScore
 *   5. Re-sort and return
 */

import env from '../../config/env.js';
import logger from '../../utils/logger.js';
import {
  embedText,
  semanticSearch,
  storeDocumentEmbedding,
  isSupabaseAvailable,
} from '../vector/supabase.js';

/**
 * Blends a semantic similarity score with a document's existing heuristic
 * rankScore using the configured blend weight.
 *
 * @param {number} semanticScore   — cosine similarity (0–1)
 * @param {number} heuristicScore  — heuristic rankScore (0–1)
 * @param {number} blendWeight     — weight for semantic portion (0–1)
 * @returns {number} blended score (0–1)
 */
function blendScores(semanticScore, heuristicScore, blendWeight) {
  return semanticScore * blendWeight + heuristicScore * (1 - blendWeight);
}

/**
 * Attempts semantic reranking via Supabase pgvector.
 * Gracefully falls back to the input documents unchanged when unavailable.
 *
 * @param {object[]} docs       — heuristically ranked top-K documents (with rankScore)
 * @param {string}   userQuery  — raw user query string
 * @returns {Promise<object[]>} — reranked documents with finalScore attached
 */
export async function semanticRerank(docs, userQuery) {
  if (!docs || docs.length === 0) return docs;

  // ── Gate: skip entirely if Supabase not configured ────────────────────
  const supabaseAvailable = await isSupabaseAvailable();
  if (!supabaseAvailable) {
    logger.debug('[Reranker] Supabase not configured — using heuristic order');
    return docs.map(d => ({ ...d, finalScore: d.rankScore ?? 0 }));
  }

  logger.info('[Reranker] Starting semantic rerank');

  try {
    // ── 1. Embed the user query ─────────────────────────────────────────
    const queryEmbedding = await embedText(userQuery);
    if (!queryEmbedding) {
      logger.warn('[Reranker] Query embedding failed — falling back to heuristics');
      return docs.map(d => ({ ...d, finalScore: d.rankScore ?? 0 }));
    }

    // ── 2. Store document embeddings (fire-and-forget, non-blocking) ────
    //    We don't await the full batch to keep latency low. Each document
    //    upsert is independent; failures are logged inside storeDocumentEmbedding.
    Promise.allSettled(docs.map(doc => storeDocumentEmbedding(doc))).then(results => {
      const stored = results.filter(r => r.status === 'fulfilled' && r.value === true).length;
      logger.debug(`[Reranker] Stored/updated ${stored}/${docs.length} document embeddings`);
    });

    // ── 3. Semantic search ──────────────────────────────────────────────
    const blendWeight    = env.semanticBlendWeight ?? 0.6;
    const semanticResults = await semanticSearch(
      queryEmbedding,
      0.3,          // low threshold to catch all candidate docs
      docs.length   // we only need scores for docs already in our pool
    );

    if (!semanticResults || semanticResults.length === 0) {
      logger.warn('[Reranker] Semantic search returned no results — using heuristics');
      return docs.map(d => ({ ...d, finalScore: d.rankScore ?? 0 }));
    }

    // ── 4. Build similarity lookup map ──────────────────────────────────
    const similarityMap = new Map(
      semanticResults.map(r => [r.source_id, r.similarity])
    );

    // ── 5. Blend scores ─────────────────────────────────────────────────
    const reranked = docs.map(doc => {
      const semanticScore  = similarityMap.get(doc.sourceId) ?? 0;
      const heuristicScore = doc.rankScore ?? 0;
      const finalScore     = blendScores(semanticScore, heuristicScore, blendWeight);

      return { ...doc, semanticScore, finalScore };
    });

    reranked.sort((a, b) => b.finalScore - a.finalScore);

    logger.info(
      `[Reranker] Semantic rerank complete — ` +
      `blend: ${(blendWeight * 100).toFixed(0)}% semantic / ${((1 - blendWeight) * 100).toFixed(0)}% heuristic`
    );

    return reranked;
  } catch (err) {
    logger.error(`[Reranker] Semantic rerank error: ${err.message} — falling back to heuristics`);
    return docs.map(d => ({ ...d, finalScore: d.rankScore ?? 0 }));
  }
}
