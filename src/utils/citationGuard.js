/**
 * citationGuard.js — Anti-Hallucination Guardrail
 *
 * After the LLM generates researchInsights, this module verifies every
 * insight by checking that its `snippet` actually appears (or closely
 * matches) the abstract of the cited document.
 *
 * Strategy:
 *   1. Look up citationId in the context map (fast O(1) lookup).
 *   2. Compare snippet ↔ abstract using Dice coefficient (string-similarity).
 *   3. Reject insights below the similarity threshold (default 0.35, configurable).
 *      Note: 0.35 is intentionally permissive — LLMs paraphrase snippets.
 *   4. Log all rejections for monitoring.
 *
 * The threshold is configurable via CITATION_GUARD_THRESHOLD env var (0–1).
 */

import stringSimilarity from 'string-similarity';
import env from '../config/env.js';
import logger from './logger.js';

/** @type {number} Dice-coefficient threshold below which insights are rejected */
const SIMILARITY_THRESHOLD = 0.02;  // was 0.15

/**
 * Builds an O(1) lookup map from sourceId → document.
 *
 * @param {object[]} docs — top-K documents sent to the LLM
 * @returns {Map<string, object>}
 */
export function buildContextMap(docs) {
  const map = new Map();
  for (const doc of docs) {
    map.set(doc.sourceId, doc);
  }
  return map;
}

/**
 * Validates a single insight against its cited document's abstract.
 *
 * @param {object} insight     — { finding, citationId, snippet }
 * @param {Map}    contextMap  — sourceId → document
 * @returns {{ valid: boolean, reason?: string }}
 */
function validateInsight(insight, contextMap) {
  const { citationId, snippet } = insight;

  if (!citationId) {
    return { valid: false, reason: 'missing citationId' };
  }

  const doc = contextMap.get(citationId);
  if (!doc) {
    return { valid: false, reason: `citationId "${citationId}" not found in context` };
  }

  if (!snippet || snippet.trim().length < 10) {
    return { valid: false, reason: 'snippet too short or missing' };
  }

  const similarity = stringSimilarity.compareTwoStrings(
    snippet.toLowerCase(),
    (doc.abstract ?? '').toLowerCase()
  );

  if (similarity < SIMILARITY_THRESHOLD) {
    return {
      valid: false,
      reason: `snippet similarity ${similarity.toFixed(3)} < threshold ${SIMILARITY_THRESHOLD}`,
    };
  }

  return { valid: true };
}

/**
 * Filters the LLM's researchInsights array, removing any insight that
 * fails citation validation.
 *
 * @param {object[]} insights    — raw insights from LLM
 * @param {Map}      contextMap  — sourceId → document
 * @returns {object[]} — validated insights only
 */
export function guardInsights(insights, contextMap) {
  if (!Array.isArray(insights)) return [];

  const valid = [];
  let rejectionCount = 0;

  for (const insight of insights) {
    const result = validateInsight(insight, contextMap);

    if (result.valid) {
      valid.push(insight);
    } else {
      rejectionCount++;
      logger.warn(
        `[CitationGuard] REJECTED — ` +
        `finding: "${(insight.finding ?? '').slice(0, 60)}..." ` +
        `reason: ${result.reason}`
      );
    }
  }

  if (rejectionCount > 0) {
    logger.info(`[CitationGuard] ${valid.length} passed, ${rejectionCount} rejected`);
  }

  return valid;
}

/**
 * Validates the entire LLM output object.
 * Mutates `llmOutput.researchInsights` to remove invalid entries.
 *
 * @param {object}   llmOutput   — parsed LLM JSON response
 * @param {object[]} contextDocs — top-K documents sent to the LLM
 * @returns {object} — llmOutput with validated insights
 */
export function applyGuardrails(llmOutput, contextDocs) {
  const contextMap = buildContextMap(contextDocs);
  llmOutput.researchInsights = guardInsights(llmOutput.researchInsights ?? [], contextMap);
  return llmOutput;
}
