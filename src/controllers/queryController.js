/**
 * queryController.js — POST /api/query
 *
 * Orchestrates the full RAG pipeline:
 *   1. Load/create session (Conversation)
 *   2. Extract medical intent via LLM normalization
 *   3. Resolve disease context (session fallback for follow-ups)
 *   4. Parallel retrieval from PubMed, OpenAlex, ClinicalTrials.gov
 *   5. Heuristic ranking → top-K selection
 *   6. Optional semantic reranking (Supabase pgvector)
 *   7. LLM synthesis with structured prompt
 *   8. Anti-hallucination citation guard
 *   9. Persist session & return response
 *
 * Bugs fixed vs original:
 *   - sessionId was hardcoded to a constant UUID (debug leftover) → uses incomingSessionId ?? uuidv4()
 *   - runLLMSynthesis already returns a parsed object; wrapping its return in parseLLMOutput() caused a double-parse crash
 *   - runLLMSynthesis was called with only 1 arg but signature expects (prompt, rankedDocs, disease)
 */

import { v4 as uuidv4 } from 'uuid';
import Conversation from '../models/Conversation.js';
import Citation from '../models/Citation.js';
import { extractMedicalIntent } from '../services/normalization/extractor.js';
import { orchestrateRetrieval } from '../services/retrieval/orchestrator.js';
import { rankDocuments } from '../services/ranking/heuristics.js';
import { semanticRerank } from '../services/ranking/reranker.js';
import { buildSynthesisPrompt } from '../services/llm/prompts.js';
import { callHuggingFace } from '../services/llm/huggingface.js';
import { callOpenRouter } from '../services/llm/openrouter.js';
import { applyGuardrails } from '../utils/citationGuard.js';
import logger from '../utils/logger.js';
import env from '../config/env.js';

// ─── Intent Classification Helpers ───────────────────────────────────────────

/**
 * Patterns that indicate the user wants more detail on the same condition
 * without triggering a fresh retrieval cycle.
 */
const EXPAND_PATTERNS = [
  /^tell me more/i,
  /^more details?/i,
  /^elaborate/i,
  /^expand on/i,
  /^can you explain more/i,
];

/**
 * Detects a new intent angle on the same disease.
 * Returns a canonical intent string or null.
 *
 * @param {string} query
 * @returns {string|null}
 */
function detectNewIntent(query) {
  const patterns = {
    treatment:  /treat(ment|ing)?|therap|drug|medication|cure|help with/i,
    causes:     /caus|why|risk factor|lead to|responsible/i,
    prognosis:  /prognos|surviv|outcome|life expectan|chance/i,
    prevention: /prevent|avoid|reduc.*risk|protect/i,
    treatment:  /side effect|adverse|complication/i, // maps to treatment intent
  };
  for (const [intent, re] of Object.entries(patterns)) {
    if (re.test(query)) return intent;
  }
  return null;
}

// ─── LLM Helpers ─────────────────────────────────────────────────────────────

/**
 * Parses LLM text output into a JSON object.
 * Strips markdown code fences and extracts the first {...} block.
 *
 * @param {string} rawText
 * @returns {object}
 * @throws {Error} if no valid JSON object is found
 */
function parseLLMOutput(rawText) {
  if (typeof rawText !== 'string') {
    throw new Error(`parseLLMOutput: expected string, got ${typeof rawText}`);
  }

  const cleaned = rawText.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start   = cleaned.indexOf('{');
  const end     = cleaned.lastIndexOf('}');

  if (start === -1 || end === -1) {
    throw new Error('LLM response did not contain a valid JSON object');
  }

  return JSON.parse(cleaned.slice(start, end + 1));
}

/**
 * Generates a fallback synthesis response when all LLMs are unavailable.
 *
 * @param {object[]} rankedDocs
 * @param {string}   disease
 * @returns {object}
 */
function fallbackSynthesis(rankedDocs, disease) {
  const topDoc  = rankedDocs[0];
  const overview = topDoc
    ? `Based on recent research, ${disease} is actively studied. ${topDoc.title}.`
    : `Research on ${disease} is ongoing.`;

  const insights = rankedDocs.slice(0, 3).map(doc => ({
    finding:    doc.title,
    citationId: doc.sourceId,
    snippet:    doc.abstract?.slice(0, 200) ?? 'No abstract available.',
  }));

  const trials = rankedDocs
    .filter(d => d.source === 'ClinicalTrials')
    .slice(0, 3)
    .map(t => ({
      nctId:    t.sourceId.replace('ctgov_', ''),
      title:    t.title,
      status:   t.status   ?? 'Unknown',
      location: t.location ?? 'Various',
      url:      t.url,
    }));

  return {
    conditionOverview: overview,
    researchInsights:  insights,
    clinicalTrials:    trials,
    disclaimer: 'Automated summary generated when AI services are unavailable. Verify independently.',
  };
}

/**
 * Runs LLM synthesis with OpenRouter → HuggingFace fallback chain.
 * Returns a PARSED object (not raw text).
 *
 * @param {string}   prompt
 * @param {object[]} rankedDocs — used for fallback only
 * @param {string}   disease    — used for fallback only
 * @returns {Promise<object>}
 */
async function runLLMSynthesis(prompt, rankedDocs, disease) {
  // Try OpenRouter first
  try {
    const rawText = await callOpenRouter(prompt, { max_tokens: 1500, temperature: 0.2 });
    return parseLLMOutput(rawText);  // ✅ parse here and return object
  } catch (orErr) {
    logger.warn(`[QueryController] OpenRouter failed: ${orErr.message} — trying HuggingFace`);
  }

  // Try HuggingFace
  try {
    const rawText = await callHuggingFace(prompt, { max_new_tokens: 1500, temperature: 0.2 });
    return parseLLMOutput(rawText);  // ✅ parse here and return object
  } catch (hfErr) {
    logger.error(`[QueryController] All LLMs failed — using fallback synthesis`);
    return fallbackSynthesis(rankedDocs, disease);  // ✅ already an object
  }
}

// ─── Main Controller ──────────────────────────────────────────────────────────

/**
 * POST /api/query — Main query handler.
 * Runs the full RAG pipeline and returns a structured response.
 *
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export async function handleQuery(req, res, next) {
  const startTime = Date.now();

  try {
    const { query: rawQuery, sessionId: incomingSessionId } = req.body;
    const sessionId = incomingSessionId ?? uuidv4(); // ✅ fix: was hardcoded constant

    logger.info(`[QueryController] Query — sessionId: ${sessionId}, query: "${rawQuery}"`);

    // ── 1. Load or create session ─────────────────────────────────────────
    let session = await Conversation.findOne({ sessionId });
    if (!session) {
      session = new Conversation({ sessionId });
    }

    // ── 2. Detect follow-up type ──────────────────────────────────────────
    const isExpandFollowUp = EXPAND_PATTERNS.some(re => re.test(rawQuery.trim()));
    const newIntent        = !isExpandFollowUp ? detectNewIntent(rawQuery) : null;

    let intent, disease, searchString, contextTerms, location;

    if (isExpandFollowUp && session.diseaseContext && session.lastResultIds.length > 0) {
      // "Tell me more" — reuse last search results
      logger.info('[QueryController] Follow-up: expanding last results');
      disease      = session.diseaseContext;
      intent       = { intent: session.lastIntent ?? 'overview', context: [], location: null };
      searchString = session.lastNormalizedQuery;
      contextTerms = [];
      location     = session.location?.city ?? null;

    } else if (newIntent && session.diseaseContext) {
      // New-intent follow-up: same disease, fresh retrieval
      logger.info(`[QueryController] Follow-up intent "${newIntent}" on "${session.diseaseContext}"`);
      disease      = session.diseaseContext;
      const extraTerms = rawQuery.toLowerCase().includes('side')
        ? ['adverse events', 'side effects', 'complications'] : [];
      contextTerms = extraTerms;
      searchString = `${disease} ${rawQuery} ${extraTerms.join(' ')}`.trim();
      location     = session.location?.city ?? null;
      intent       = { intent: newIntent, context: contextTerms, location };

    } else {
      // Fresh query: full normalization
      intent       = await extractMedicalIntent(rawQuery);
      disease      = intent.disease;
      searchString = intent.searchString;
      contextTerms = intent.context   ?? [];
      location     = intent.location  ?? session.location?.city ?? null;

      if (!disease && session.diseaseContext) {
        logger.info(`[QueryController] Disease null — using session context: "${session.diseaseContext}"`);
        disease      = session.diseaseContext;
        searchString = `${disease} ${searchString}`.trim();
      }
    }

    // ── 3. Validate disease ───────────────────────────────────────────────
    if (!disease) {
      return res.status(400).json({
        success: false,
        error: 'Please specify a medical condition (e.g., "diabetes treatments" or "lung cancer vitamin D").',
      });
    }

    // ── 4. Parallel retrieval ─────────────────────────────────────────────
    let documents, sourceCounts, totalRaw;

    if (isExpandFollowUp && session.lastResultIds.length > 0) {
      const cachedDocs = await Citation.find({ sourceId: { $in: session.lastResultIds } }).lean();
      documents    = cachedDocs;
      sourceCounts = { cached: cachedDocs.length };
      totalRaw     = cachedDocs.length;
      logger.info(`[QueryController] Reused ${cachedDocs.length} cached docs for "tell me more"`);
    } else {
      ({ documents, sourceCounts, totalRaw } = await orchestrateRetrieval({
        searchString,
        disease,
        context:  Array.isArray(contextTerms) ? contextTerms : [],
        location,
      }));
    }

    if (documents.length === 0) {
      return res.status(200).json({
        success: false,
        error: `No research documents found for "${disease}". Try a different condition or broader terms.`,
        meta: { totalRetrieved: 0, filteredForLLM: 0, processingTimeMs: Date.now() - startTime },
      });
    }

    // ── 5. Heuristic ranking ──────────────────────────────────────────────
    const intentTerms        = [disease, ...(Array.isArray(contextTerms) ? contextTerms : [])];
    const heuristicallyRanked = rankDocuments(documents, intentTerms, env.topKForLLM);

    // ── 6. Semantic reranking (Supabase, optional) ────────────────────────
    const rankedDocs = await semanticRerank(heuristicallyRanked, rawQuery);

    // ── 7. Persist top documents to Citation cache ────────────────────────
    const upsertOps = rankedDocs.map(doc => ({
      updateOne: {
        filter: { sourceId: doc.sourceId },
        update: { $set: { ...doc } },
        upsert: true,
      },
    }));
    if (upsertOps.length > 0) {
      await Citation.bulkWrite(upsertOps, { ordered: false });
    }

    // ── 8. Build LLM synthesis prompt ────────────────────────────────────
    const synthesisPrompt = buildSynthesisPrompt({
      rankedDocs,
      disease,
      intent:       intent.intent ?? 'overview',
      contextTerms: Array.isArray(contextTerms) ? contextTerms : [],
    });

    // ── 9. LLM synthesis ──────────────────────────────────────────────────
    // ✅ fix: runLLMSynthesis already returns a parsed object — no double parse
    const llmResult = await runLLMSynthesis(synthesisPrompt, rankedDocs, disease);

    // ── 10. Anti-hallucination guardrail ──────────────────────────────────
    const guardedResult = applyGuardrails(llmResult, rankedDocs);

    if (Array.isArray(guardedResult.researchInsights)) {
      guardedResult.researchInsights = guardedResult.researchInsights.slice(0, env.topKFinalOutput);
    }

    // ── 11. Persist session ───────────────────────────────────────────────
    session.diseaseContext      = disease;
    session.lastIntent          = intent.intent ?? 'overview';
    session.lastNormalizedQuery = searchString;
    session.lastResultIds       = rankedDocs.slice(0, 10).map(d => d.sourceId);
    if (location) session.location = { city: location, country: null };

    session.history.push(
      { role: 'user',      content: rawQuery,                    timestamp: new Date() },
      { role: 'assistant', content: JSON.stringify(guardedResult), timestamp: new Date() }
    );
    if (session.history.length > 20) session.history = session.history.slice(-20);
    await session.save();

    // ── 12. Respond ───────────────────────────────────────────────────────
    const processingTimeMs = Date.now() - startTime;
    logger.info(`[QueryController] Done — ${processingTimeMs}ms`);

    return res.status(200).json({
      success: true,
      sessionId,
      data: guardedResult,
      meta: {
        totalRetrieved:    totalRaw,
        afterDeduplication: documents.length,
        filteredForLLM:    rankedDocs.length,
        processingTimeMs,
        sourceCounts,
      },
    });
  } catch (err) {
    next(err);
  }
}
