/**
 * heuristics.js — Heuristic Ranking Service
 *
 * Scores each document across four dimensions and selects the top-N
 * candidates to pass as LLM context. Reduces hallucination risk by
 * ensuring only high-quality, recent, relevant documents reach the LLM.
 *
 * Score = (Recency × 0.4) + (Authority × 0.3) + (AbstractQuality × 0.2) + (KeywordBoost × 0.1)
 */

import env from '../../config/env.js';
import logger from '../../utils/logger.js';

const CURRENT_YEAR = new Date().getFullYear();

// ─── Individual scoring components ────────────────────────────────────────

/**
 * Recency score: heavily favors recent publications.
 * @param {number|null} year
 * @returns {number} 0.0–1.0
 */
function recencyScore(year) {
  if (!year) return 0.05;
  const age = CURRENT_YEAR - year;
  if (age <= 1) return 1.0;
  if (age <= 2) return 0.8;
  if (age <= 5) return 0.5;
  if (age <= 10) return 0.3;
  return 0.1;
}

/**
 * Authority score: proxy for peer-review quality.
 * PubMed articles are indexed after editorial review, so they rank highest.
 * @param {string} source
 * @returns {number} 0.0–1.0
 */
function authorityScore(source) {
  switch (source) {
    case 'PubMed':         return 0.9;
    case 'OpenAlex':       return 0.7; // Covers high-impact journals but also preprints
    case 'ClinicalTrials': return 0.6;
    default:               return 0.4;
  }
}

/**
 * Abstract quality score: longer abstracts tend to contain more evidence.
 * @param {string} abstract
 * @returns {number} 0.0–1.0
 */
function abstractQualityScore(abstract) {
  const len = (abstract ?? '').length;
  if (len >= 500) return 1.0;
  if (len >= 300) return 0.7;
  if (len >= 150) return 0.4;
  return 0.2;
}

/**
 * Keyword boost: rewards documents that mention the user's specific terms.
 * @param {object} doc
 * @param {string[]} intentTerms — disease + context terms from the extracted intent
 * @returns {number} 0.0–1.0
 */
function keywordBoostScore(doc, intentTerms) {
  if (!intentTerms || intentTerms.length === 0) return 0;

  const haystack = `${doc.title ?? ''} ${doc.abstract ?? ''}`.toLowerCase();
  const matchCount = intentTerms.filter((term) =>
    haystack.includes(term.toLowerCase())
  ).length;

  return Math.min(matchCount / intentTerms.length, 1.0);
}

// ─── Main scoring function ────────────────────────────────────────────────

/**
 * Computes a composite heuristic score for a single document.
 *
 * @param {object} doc
 * @param {string[]} intentTerms
 * @returns {number} 0.0–1.0
 */
export function scoreDocument(doc, intentTerms = []) {
  const recency       = recencyScore(doc.year);
  const authority     = authorityScore(doc.source);
  const abstractQual  = abstractQualityScore(doc.abstract);
  const keywordBoost  = keywordBoostScore(doc, intentTerms);

  return (
    recency      * 0.4 +
    authority    * 0.3 +
    abstractQual * 0.2 +
    keywordBoost * 0.1
  );
}

// ─── Batch ranking ────────────────────────────────────────────────────────

/**
 * Scores and ranks all documents, returning the top-K for LLM context.
 *
 * @param {object[]} docs
 * @param {string[]} intentTerms
 * @param {number}   topK — documents to return (default: env.topKForLLM)
 * @returns {object[]} — sorted by score desc, annotated with rankScore
 */
export function rankDocuments(docs, intentTerms = [], topK = env.topKForLLM) {
  const scored = docs.map((doc) => ({
    ...doc,
    rankScore: scoreDocument(doc, intentTerms),
  }));

  scored.sort((a, b) => b.rankScore - a.rankScore);

  const top = scored.slice(0, topK);

  logger.info(
    `[Heuristics] Ranked ${docs.length} docs → selected top ${top.length} for LLM ` +
      `(score range: ${top.at(-1)?.rankScore.toFixed(2)}–${top[0]?.rankScore.toFixed(2)})`
  );

  return top;
}
