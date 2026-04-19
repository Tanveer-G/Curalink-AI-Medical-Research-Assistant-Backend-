/**
 * streamController.js — POST /api/query/stream
 *
 * Provides real-time pipeline visibility via Server-Sent Events (SSE).
 * The client receives a live event stream as each pipeline stage completes,
 * ending with the full JSON payload in a `complete` event.
 *
 * Event sequence:
 *   intent_extracted   → disease + intent resolved
 *   retrieval_started  → parallel fetch begins
 *   source_completed   → per-source count (fires up to 3×)
 *   deduplication_done → unique doc count after merge
 *   ranking_done       → top-K heuristic docs selected
 *   reranking_done     → semantic rerank complete (or skipped)
 *   llm_started        → LLM synthesis begins
 *   llm_completed      → raw LLM output received
 *   guardrails_done    → citation guard applied, final insight count
 *   complete           → full response payload (mirrors POST /api/query)
 *   error              → pipeline error (stream closes after this)
 *
 * SSE wire format (per spec):
 *   event: <eventName>\n
 *   data: <JSON string>\n\n
 *
 * Graceful fallback:
 *   If the client does not send `Accept: text/event-stream`, the endpoint
 *   returns a regular JSON response identical to POST /api/query.
 */

import { v4 as uuidv4 } from 'uuid';
// import { EventEmitter } from 'events';
import Conversation from '../models/Conversation.js';
import Citation from '../models/Citation.js';
import { extractMedicalIntent } from '../services/normalization/extractor.js';
import { fetchFromPubMed } from '../services/retrieval/pubmed.js';
import { fetchFromOpenAlex } from '../services/retrieval/openalex.js';
import { fetchFromCTGov } from '../services/retrieval/ctgov.js';
import { deduplicateDocs } from '../utils/deduplicator.js';
import { rankDocuments } from '../services/ranking/heuristics.js';
import { semanticRerank } from '../services/ranking/reranker.js';
import { buildSynthesisPrompt } from '../services/llm/prompts.js';
import { callOpenRouter } from '../services/llm/openrouter.js';
import { callHuggingFace } from '../services/llm/huggingface.js';
import { applyGuardrails } from '../utils/citationGuard.js';
import logger from '../utils/logger.js';
import env from '../config/env.js';

// ─── SSE Helpers ──────────────────────────────────────────────────────────────

/**
 * Sends a single SSE event to the response stream.
 *
 * @param {import('express').Response} res
 * @param {string} event — event name
 * @param {object} data  — payload (will be JSON.stringify'd)
 */
function sendEvent(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/**
 * Sets the SSE response headers and returns the flush function.
 * Also sets a 55s comment heartbeat to prevent proxy timeouts.
 *
 * @param {import('express').Response} res
 * @returns {{ flush: () => void, stopHeartbeat: () => void }}
 */
function initSSE(res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering
  res.flushHeaders();

  // Heartbeat every 25s to prevent proxy/firewall timeout
  const heartbeatInterval = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 25000);

  const stopHeartbeat = () => clearInterval(heartbeatInterval);

  return { stopHeartbeat };
}

// ─── LLM Helpers ─────────────────────────────────────────────────────────────

function parseLLMOutput(rawText) {
  if (typeof rawText !== 'string') throw new Error('LLM output is not a string');
  const cleaned = rawText.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start   = cleaned.indexOf('{');
  const end     = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON object in LLM output');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function fallbackSynthesis(rankedDocs, disease) {
  const topDoc = rankedDocs[0];
  return {
    conditionOverview: topDoc
      ? `Based on recent research, ${disease} is actively studied. ${topDoc.title}.`
      : `Research on ${disease} is ongoing.`,
    researchInsights: rankedDocs.slice(0, 3).map(doc => ({
      finding:    doc.title,
      citationId: doc.sourceId,
      snippet:    doc.abstract?.slice(0, 200) ?? 'No abstract available.',
    })),
    clinicalTrials: rankedDocs
      .filter(d => d.source === 'ClinicalTrials').slice(0, 3)
      .map(t => ({
        nctId:    t.sourceId.replace('ctgov_', ''),
        title:    t.title,
        status:   t.status   ?? 'Unknown',
        location: t.location ?? 'Various',
        url:      t.url,
      })),
    disclaimer: 'Automated summary (AI services unavailable). Verify independently.',
  };
}

// ─── Streaming Pipeline ───────────────────────────────────────────────────────

/**
 * Runs the full RAG pipeline while emitting SSE progress events.
 * Shared by handleStreamQuery (SSE mode) and handleQuery (JSON fallback).
 *
 * @param {object}   params
 * @param {string}   params.rawQuery
 * @param {string}   params.sessionId
 * @param {Function} params.emit — (eventName, data) => void  (no-op for JSON mode)
 * @returns {Promise<{ guardedResult, meta }>}
 */
async function runPipeline({ rawQuery, sessionId, emit }) {
  const startTime = Date.now();

  // ── Session ───────────────────────────────────────────────────────────
  let session = await Conversation.findOne({ sessionId });
  if (!session) session = new Conversation({ sessionId });

  // ── Intent extraction ─────────────────────────────────────────────────
  const intent     = await extractMedicalIntent(rawQuery);
  let disease      = intent.disease;
  let searchString = intent.searchString;
  let contextTerms = intent.context  ?? [];
  let location     = intent.location ?? session.location?.city ?? null;

  // If disease is null or string "null", use session context
  if ((!disease || disease === 'null') && session.diseaseContext) {
    disease = session.diseaseContext;
    searchString = `${disease} ${searchString}`.trim();
  }

  if (!disease && session.diseaseContext) {
    disease      = session.diseaseContext;
    searchString = `${disease} ${searchString}`.trim();
  }

  if (!disease) {
    throw Object.assign(new Error('NO_DISEASE'), { statusCode: 400 });
  }

  emit('intent_extracted', { disease, intent: intent.intent, searchString });

  // ── Parallel retrieval ────────────────────────────────────────────────
  emit('retrieval_started', { disease, sources: ['PubMed', 'OpenAlex', 'ClinicalTrials'] });

  const contextStr = contextTerms.join(' ');
  const [pubmedResult, openAlexResult, ctGovResult] = await Promise.allSettled([
    fetchFromPubMed(searchString, disease),
    fetchFromOpenAlex(searchString),
    fetchFromCTGov(disease, contextStr || searchString, location),
  ]);

  const sourceCounts = { PubMed: 0, OpenAlex: 0, ClinicalTrials: 0 };
  const allDocs      = [];

  if (pubmedResult.status === 'fulfilled') {
    sourceCounts.PubMed = pubmedResult.value.length;
    allDocs.push(...pubmedResult.value);
    emit('source_completed', { source: 'PubMed', count: sourceCounts.PubMed });
  } else {
    logger.error(`[Stream] PubMed failed: ${pubmedResult.reason?.message}`);
    emit('source_completed', { source: 'PubMed', count: 0, error: pubmedResult.reason?.message });
  }

  if (openAlexResult.status === 'fulfilled') {
    sourceCounts.OpenAlex = openAlexResult.value.length;
    allDocs.push(...openAlexResult.value);
    emit('source_completed', { source: 'OpenAlex', count: sourceCounts.OpenAlex });
  } else {
    logger.error(`[Stream] OpenAlex failed: ${openAlexResult.reason?.message}`);
    emit('source_completed', { source: 'OpenAlex', count: 0, error: openAlexResult.reason?.message });
  }

  if (ctGovResult.status === 'fulfilled') {
    sourceCounts.ClinicalTrials = ctGovResult.value.length;
    allDocs.push(...ctGovResult.value);
    emit('source_completed', { source: 'ClinicalTrials', count: sourceCounts.ClinicalTrials });
  } else {
    logger.error(`[Stream] ClinicalTrials failed: ${ctGovResult.reason?.message}`);
    emit('source_completed', { source: 'ClinicalTrials', count: 0, error: ctGovResult.reason?.message });
  }

  const totalRaw  = allDocs.length;
  const documents = deduplicateDocs(allDocs);
  emit('deduplication_done', { rawCount: totalRaw, uniqueCount: documents.length });

  if (documents.length === 0) {
    throw Object.assign(new Error('NO_RESULTS'), { statusCode: 200, disease });
  }

  // ── Heuristic ranking ─────────────────────────────────────────────────
  const intentTerms        = [disease, ...contextTerms];
  const heuristicallyRanked = rankDocuments(documents, intentTerms, env.topKForLLM);
  emit('ranking_done', { topK: heuristicallyRanked.length });

  // ── Semantic reranking ────────────────────────────────────────────────
  const rankedDocs = await semanticRerank(heuristicallyRanked, rawQuery);
  emit('reranking_done', {
    count:    rankedDocs.length,
    semantic: rankedDocs[0]?.semanticScore !== undefined,
  });

  // ── Persist citation cache ────────────────────────────────────────────
  const upsertOps = rankedDocs.map(doc => ({
    updateOne: { filter: { sourceId: doc.sourceId }, update: { $set: { ...doc } }, upsert: true },
  }));
  if (upsertOps.length > 0) await Citation.bulkWrite(upsertOps, { ordered: false });

  // ── LLM synthesis ─────────────────────────────────────────────────────
  const synthesisPrompt = buildSynthesisPrompt({
    rankedDocs,
    disease,
    intent:       intent.intent ?? 'overview',
    contextTerms: Array.isArray(contextTerms) ? contextTerms : [],
  });

  emit('llm_started', { model: env.openRouterModel, docs: rankedDocs.length });

  let llmResult;
  try {
    const rawText = await callOpenRouter(synthesisPrompt, { max_tokens: 1500, temperature: 0.2 });
    llmResult     = parseLLMOutput(rawText);
  } catch {
    try {
      const rawText = await callHuggingFace(synthesisPrompt, { max_new_tokens: 1500, temperature: 0.2 });
      llmResult     = parseLLMOutput(rawText);
    } catch {
      llmResult = fallbackSynthesis(rankedDocs, disease);
    }
  }
  emit('llm_completed', { insightCount: llmResult.researchInsights?.length ?? 0 });

  // ── Guardrails ────────────────────────────────────────────────────────
  const guardedResult = applyGuardrails(llmResult, rankedDocs);
  if (Array.isArray(guardedResult.researchInsights)) {
    guardedResult.researchInsights = guardedResult.researchInsights.slice(0, env.topKFinalOutput);
  }
  emit('guardrails_done', { insightCount: guardedResult.researchInsights?.length ?? 0 });

  // ── Persist session ───────────────────────────────────────────────────
  session.diseaseContext      = disease;
  session.lastIntent          = intent.intent ?? 'overview';
  session.lastNormalizedQuery = searchString;
  session.lastResultIds       = rankedDocs.slice(0, 10).map(d => d.sourceId);
  if (location) session.location = { city: location, country: null };
  session.history.push(
    { role: 'user',      content: rawQuery,                     timestamp: new Date() },
    { role: 'assistant', content: JSON.stringify(guardedResult), timestamp: new Date() }
  );
  if (session.history.length > 20) session.history = session.history.slice(-20);
  await session.save();

  const processingTimeMs = Date.now() - startTime;
  const meta = { totalRetrieved: totalRaw, afterDeduplication: documents.length,
                 filteredForLLM: rankedDocs.length, processingTimeMs, sourceCounts };

  return { guardedResult, meta, sessionId };
}

// ─── Exported Handlers ────────────────────────────────────────────────────────

/**
 * POST /api/query/stream
 *
 * Returns a Server-Sent Events stream. Falls back to JSON if the client
 * does not accept `text/event-stream`.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export async function handleStreamQuery(req, res, next) {
  const { query: rawQuery, sessionId: incomingSessionId } = req.body;
  const sessionId = incomingSessionId ?? uuidv4();

  // ── Graceful fallback: client doesn't support SSE ─────────────────────
  const acceptsSSE = (req.headers.accept ?? '').includes('text/event-stream');
  if (!acceptsSSE) {
    logger.info(`[Stream] Client does not accept SSE — returning JSON for session ${sessionId}`);
    // Re-use JSON pipeline, no emit
    try {
      const { guardedResult, meta } = await runPipeline({
        rawQuery, sessionId, emit: () => {},
      });
      return res.status(200).json({ success: true, sessionId, data: guardedResult, meta });
    } catch (err) {
      return next(err);
    }
  }

  // ── SSE mode ──────────────────────────────────────────────────────────
  const { stopHeartbeat } = initSSE(res);

  logger.info(`[Stream] SSE started — sessionId: ${sessionId}`);

  // Emit helper bound to this response
  const emit = (event, data) => {
    try { sendEvent(res, event, data); } catch { /* client disconnected */ }
  };

  try {
    const { guardedResult, meta } = await runPipeline({ rawQuery, sessionId, emit });

    emit('complete', { success: true, sessionId, data: guardedResult, meta });

    stopHeartbeat();
    res.end();
  } catch (err) {
    stopHeartbeat();

    if (err.message === 'NO_DISEASE') {
      emit('error', {
        success: false,
        error: 'Please specify a medical condition (e.g., "diabetes treatments").',
      });
    } else if (err.message === 'NO_RESULTS') {
      emit('error', { success: false, error: `No results found for "${err.disease}".` });
    } else {
      logger.error(`[Stream] Pipeline error: ${err.message}`);
      emit('error', { success: false, error: 'Internal pipeline error. Please try again.' });
    }

    res.end();
  }
}
