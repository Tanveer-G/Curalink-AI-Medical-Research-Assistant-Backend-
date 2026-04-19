/**
 * supabase.js — Supabase pgvector Integration
 *
 * Provides semantic embedding & similarity search using:
 *   - HuggingFace Inference API (sentence-transformers/all-MiniLM-L6-v2)
 *   - Supabase PostgreSQL with pgvector extension
 *
 * This module is fully optional: if SUPABASE_URL / SUPABASE_KEY are absent,
 * every exported function is a graceful no-op so the rest of the pipeline
 * continues unaffected.
 *
 * ─── SQL MIGRATION ───────────────────────────────────────────────────────────
 * Run once in Supabase SQL editor to enable vector search:
 *
 *   -- 1. Enable pgvector
 *   CREATE EXTENSION IF NOT EXISTS vector;
 *
 *   -- 2. Documents table (stores abstract embeddings)
 *   CREATE TABLE IF NOT EXISTS documents (
 *     id          BIGSERIAL PRIMARY KEY,
 *     source_id   TEXT UNIQUE NOT NULL,       -- e.g. "pubmed_12345"
 *     title       TEXT,
 *     abstract    TEXT,
 *     source      TEXT,                       -- PubMed | OpenAlex | ClinicalTrials
 *     year        INTEGER,
 *     url         TEXT,
 *     embedding   VECTOR(384),               -- all-MiniLM-L6-v2 produces 384-dim
 *     created_at  TIMESTAMPTZ DEFAULT NOW(),
 *     updated_at  TIMESTAMPTZ DEFAULT NOW()
 *   );
 *
 *   -- 3. IVFFlat index for fast approximate cosine search
 *   CREATE INDEX IF NOT EXISTS documents_embedding_idx
 *     ON documents USING ivfflat (embedding vector_cosine_ops)
 *     WITH (lists = 100);
 *
 *   -- 4. RPC function used by semanticSearch()
 *   CREATE OR REPLACE FUNCTION match_documents(
 *     query_embedding VECTOR(384),
 *     match_threshold FLOAT,
 *     match_count     INT
 *   )
 *   RETURNS TABLE (
 *     source_id  TEXT,
 *     title      TEXT,
 *     abstract   TEXT,
 *     source     TEXT,
 *     year       INTEGER,
 *     url        TEXT,
 *     similarity FLOAT
 *   )
 *   LANGUAGE SQL STABLE AS $$
 *     SELECT
 *       source_id, title, abstract, source, year, url,
 *       1 - (embedding <=> query_embedding) AS similarity
 *     FROM documents
 *     WHERE 1 - (embedding <=> query_embedding) > match_threshold
 *     ORDER BY embedding <=> query_embedding
 *     LIMIT match_count;
 *   $$;
 * ─────────────────────────────────────────────────────────────────────────────
 */

// import env from '../../config/env.js';
// import logger from '../../utils/logger.js';

// // ── Lazy singletons ───────────────────────────────────────────────────────────

// let _supabase = null;
// let _hfClient = null;

// /**
//  * Returns an initialised Supabase client, or null if not configured.
//  * Uses a lazy singleton so the client is only created once per process.
//  *
//  * @returns {Promise<import('@supabase/supabase-js').SupabaseClient|null>}
//  */
// async function getSupabaseClient() {
//   if (_supabase) return _supabase;
//   if (!env.supabaseUrl || !env.supabaseKey) return null;

//   try {
//     const { createClient } = await import('@supabase/supabase-js');
//     _supabase = createClient(env.supabaseUrl, env.supabaseKey);
//     logger.info('[Supabase] Client initialised');
//     return _supabase;
//   } catch {
//     logger.warn('[Supabase] @supabase/supabase-js not installed — install with: npm i @supabase/supabase-js');
//     return null;
//   }
// }

// /**
//  * Returns a lazy HuggingFace InferenceClient, or null if not configured.
//  *
//  * @returns {Promise<import('@huggingface/inference').HfInference|null>}
//  */
// async function getHFClient() {
//   if (_hfClient) return _hfClient;
//   if (!env.hfApiToken) return null;

//   try {
//     const { HfInference } = await import('@huggingface/inference');
//     _hfClient = new HfInference(env.hfApiToken);
//     return _hfClient;
//   } catch {
//     logger.warn('[Supabase] @huggingface/inference not available');
//     return null;
//   }
// }

// // ── Public API ────────────────────────────────────────────────────────────────

// /**
//  * Generates a 384-dimension embedding for the given text using
//  * sentence-transformers/all-MiniLM-L6-v2 via HuggingFace Inference API.
//  *
//  * @param {string} text — The text to embed (query or document abstract)
//  * @returns {Promise<number[]|null>} — Embedding vector, or null on failure
//  */
// export async function embedText(text) {
//   const hf = await getHFClient();
//   if (!hf) return null;

//   try {
//     const result = await hf.featureExtraction({
//       model: env.hfEmbeddingModel,
//       inputs: text.slice(0, 512), // model max context window
//     });

//     // HF returns nested arrays for batch inputs; unwrap if needed
//     const embedding = Array.isArray(result[0]) ? result[0] : result;
//     return embedding;
//   } catch (err) {
//     logger.warn(`[Supabase] embedText failed: ${err.message}`);
//     return null;
//   }
// }

// /**
//  * Upserts a document and its abstract embedding into the Supabase
//  * `documents` table. Idempotent — safe to call on every query cycle.
//  *
//  * @param {object} doc — A ranked document from the retrieval pipeline
//  * @param {string} doc.sourceId
//  * @param {string} doc.title
//  * @param {string} doc.abstract
//  * @param {string} doc.source
//  * @param {number} [doc.year]
//  * @param {string} [doc.url]
//  * @returns {Promise<boolean>} — true if stored successfully
//  */
// export async function storeDocumentEmbedding(doc) {
//   const client = await getSupabaseClient();
//   if (!client) return false;

//   const embedding = await embedText(doc.abstract ?? doc.title ?? '');
//   if (!embedding) return false;

//   const { error } = await client.from('documents').upsert(
//     {
//       source_id: doc.sourceId,
//       title:     doc.title     ?? '',
//       abstract:  doc.abstract  ?? '',
//       source:    doc.source    ?? '',
//       year:      doc.year      ?? null,
//       url:       doc.url       ?? '',
//       embedding,
//       updated_at: new Date().toISOString(),
//     },
//     { onConflict: 'source_id' }
//   );

//   if (error) {
//     logger.warn(`[Supabase] storeDocumentEmbedding error: ${error.message}`);
//     return false;
//   }

//   return true;
// }

// /**
//  * Performs cosine-similarity search against stored document embeddings
//  * using the Supabase `match_documents` RPC function.
//  *
//  * @param {number[]} queryEmbedding  — 384-dim query vector
//  * @param {number}   matchThreshold  — Minimum cosine similarity (0–1)
//  * @param {number}   matchCount      — Maximum results to return
//  * @returns {Promise<Array<{source_id:string, similarity:number}>|null>}
//  */
// export async function semanticSearch(queryEmbedding, matchThreshold = 0.5, matchCount = 20) {
//   const client = await getSupabaseClient();
//   if (!client) return null;

//   const { data, error } = await client.rpc('match_documents', {
//     query_embedding: queryEmbedding,
//     match_threshold: matchThreshold,
//     match_count:     matchCount,
//   });

//   if (error) {
//     logger.warn(`[Supabase] semanticSearch RPC error: ${error.message}`);
//     return null;
//   }

//   return data; // Array of { source_id, title, abstract, source, year, url, similarity }
// }

// /**
//  * Returns true if Supabase credentials are configured and the client
//  * is reachable. Used by the reranker to gate semantic search.
//  *
//  * @returns {Promise<boolean>}
//  */
// export async function isSupabaseAvailable() {
//   const client = await getSupabaseClient();
//   return client !== null;
// }
import env from '../../config/env.js';
import logger from '../../utils/logger.js';

// ── Lazy singletons ───────────────────────────────────────────────────────────

let _supabase = null;

/**
 * Returns an initialised Supabase client, or null if not configured.
 */
async function getSupabaseClient() {
  if (_supabase) return _supabase;
  if (!env.supabaseUrl || !env.supabaseKey) return null;

  try {
    const { createClient } = await import('@supabase/supabase-js');
    _supabase = createClient(env.supabaseUrl, env.supabaseKey);
    logger.info('[Supabase] Client initialised');
    return _supabase;
  } catch {
    logger.warn('[Supabase] @supabase/supabase-js not installed — install with: npm i @supabase/supabase-js');
    return null;
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Generates an embedding for the given text using HuggingFace's
 * sentence-transformers/all-MiniLM-L6-v2 via the router endpoint.
 *
 * @param {string} text — The text to embed (max ~512 tokens)
 * @returns {Promise<number[]|null>} — 384-dim embedding vector, or null on failure
 */

/**
 * Generates an embedding for the given text using HuggingFace Router API.
 * Uses the proven endpoint from the working Python implementation.
 */
export async function embedText(text) {
  if (!env.hfApiToken) {
    logger.warn('[Supabase] HF_API_TOKEN missing — cannot embed text');
    return null;
  }

  const url = 'https://router.huggingface.co/hf-inference/models/sentence-transformers/all-MiniLM-L6-v2/pipeline/feature-extraction';

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.hfApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        inputs: text.slice(0, 512),
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const embedding = await response.json();
    
    // Verify it's a valid embedding array
    if (!Array.isArray(embedding) || embedding.length === 0 || typeof embedding[0] !== 'number') {
      throw new Error('Unexpected embedding format');
    }

    return embedding;
  } catch (err) {
    logger.warn(`[Supabase] embedText failed: ${err.message}`);
    return null;
  }
}
/**
 * Upserts a document and its abstract embedding into the Supabase `documents` table.
 */
export async function storeDocumentEmbedding(doc) {
  const client = await getSupabaseClient();
  if (!client) return false;

  const embedding = await embedText(doc.abstract ?? doc.title ?? '');
  if (!embedding) return false;

  const { error } = await client.from('documents').upsert(
    {
      source_id: doc.sourceId,
      title:     doc.title     ?? '',
      abstract:  doc.abstract  ?? '',
      source:    doc.source    ?? '',
      year:      doc.year      ?? null,
      url:       doc.url       ?? '',
      embedding,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'source_id' }
  );

  if (error) {
    logger.warn(`[Supabase] storeDocumentEmbedding error: ${error.message}`);
    return false;
  }

  return true;
}

/**
 * Performs cosine-similarity search against stored document embeddings.
 */
export async function semanticSearch(queryEmbedding, matchThreshold = 0.5, matchCount = 20) {
  const client = await getSupabaseClient();
  if (!client) return null;

  const { data, error } = await client.rpc('match_documents', {
    query_embedding: queryEmbedding,
    match_threshold: matchThreshold,
    match_count:     matchCount,
  });

  if (error) {
    logger.warn(`[Supabase] semanticSearch RPC error: ${error.message}`);
    return null;
  }

  return data;
}

/**
 * Returns true if Supabase is configured and reachable.
 */
export async function isSupabaseAvailable() {
  const client = await getSupabaseClient();
  return client !== null;
}