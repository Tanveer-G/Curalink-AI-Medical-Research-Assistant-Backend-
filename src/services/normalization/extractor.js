/**
 * extractor.js — Hybrid Medical Intent Extraction Layer
 *
 * Converts a raw user query into structured medical intent using:
 *   1. Rules-based extraction (fast, uses disease dictionary)
 *   2. OpenRouter (primary LLM) → HuggingFace (fallback)
 *   3. Heuristic fallback as last resort
 *
 * This hybrid approach avoids unnecessary LLM calls, saves rate limits,
 * and ensures the demo is fast and reliable.
 */

import { callHuggingFace } from '../llm/huggingface.js';
import { callOpenRouter } from '../llm/openrouter.js';
import { buildExtractionPrompt } from './prompts.js';
import logger from '../../utils/logger.js';
import diseaseDictionary from '../../data/diseaseDictionary.js';

const MIN_DISEASE_CONFIDENCE = 0.7;
const MIN_QUERY_LENGTH = 5;

// Intent detection patterns (regex)
const INTENT_PATTERNS = {
  treatment:  /\b(treat|therapy|drug|medication|cure|manage|intervention)\b/i,
  causes:     /\b(cause|why|risk factor|etiology|trigger)\b/i,
  prognosis:  /\b(prognosis|survival|outcome|life expectancy|mortality)\b/i,
  prevention: /\b(prevent|avoid|reduce risk|protect)\b/i,
};

/**
 * @typedef {Object} MedicalIntent
 * @property {string|null}  disease
 * @property {string}       intent   — treatment|causes|prognosis|prevention|overview
 * @property {string[]}     context
 * @property {string|null}  location
 * @property {string[]}     noise
 * @property {number}       confidence
 * @property {string}       searchString
 */

// ─────────────────────────────────────────────────────────────────────────────
// Rules‑Based Fast Path (Uses your diseaseDictionary.json)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fast substring match against the disease dictionary.
 * Returns the canonical disease name and a confidence score.
 */
function extractDiseaseWithRules(rawQuery) {
  const lowerQuery = rawQuery.toLowerCase();
  for (const entry of diseaseDictionary) {
    const terms = [entry.name, ...(entry.synonyms || [])];
    for (const term of terms) {
      if (lowerQuery.includes(term.toLowerCase())) {
        return { disease: entry.name, confidence: 0.95 };
      }
    }
  }
  return { disease: null, confidence: 0 };
}

/**
 * Detect intent using regex patterns.
 */
function detectIntentWithRules(rawQuery) {
  const lower = rawQuery.toLowerCase();
  for (const [intent, pattern] of Object.entries(INTENT_PATTERNS)) {
    if (pattern.test(lower)) return intent;
  }
  return 'overview';
}

/**
 * Extract simple context keywords (length > 3, not stopwords).
 */
function extractContextPhrases(rawQuery) {
  const stopwords = new Set(['what','when','where','who','how','does','can','will','is','are','the','and','for','with','from','that','this','have','has','been','was','were']);
  return rawQuery
    .split(/[\s,;.!?]+/)
    .filter(w => w.length > 3 && !stopwords.has(w.toLowerCase()))
    .slice(0, 5);
}

/**
 * Pre-extraction using only rules (no LLM).
 */
function preExtractWithRules(rawQuery) {
  const { disease, confidence } = extractDiseaseWithRules(rawQuery);
  const intent = detectIntentWithRules(rawQuery);
  const context = extractContextPhrases(rawQuery);
  return { disease, diseaseConfidence: confidence, intent, context };
}

// ─────────────────────────────────────────────────────────────────────────────
// LLM Parsing & Fallback
// ─────────────────────────────────────────────────────────────────────────────

function parseIntentJSON(rawText) {
  const cleaned = rawText.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) return null;

  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));

    // Convert literal "null" strings to actual null
    const normalize = (val) => (val === 'null' || val === null ? null : val);

    return {
      disease: normalize(parsed.disease),
      intent: parsed.intent ?? 'overview',
      context: Array.isArray(parsed.context) ? parsed.context : [],
      location: normalize(parsed.location),
      noise: Array.isArray(parsed.noise) ? parsed.noise : [],
    };
  } catch {
    logger.warn('[Extractor] Failed to parse LLM intent JSON');
    return null;
  }
}

/**
 * Call LLMs with OpenRouter primary, HuggingFace fallback.
 */
async function llmExtraction(rawQuery) {
  const prompt = buildExtractionPrompt(rawQuery);
  try {
    const output = await callOpenRouter(prompt, { max_tokens: 300, temperature: 0.1 });
    logger.debug('[Extractor] OpenRouter call succeeded');
    return parseIntentJSON(output);
  } catch (orErr) {
    logger.warn(`[Extractor] OpenRouter failed: ${orErr.message}. Trying HuggingFace.`);
    try {
      const output = await callHuggingFace(prompt, { max_new_tokens: 300, temperature: 0.1 });
      logger.debug('[Extractor] HuggingFace call succeeded');
      return parseIntentJSON(output);
    } catch (hfErr) {
      logger.error(`[Extractor] HuggingFace also failed: ${hfErr.message}`);
      return null;
    }
  }
}

/**
 * Heuristic fallback (uses dictionary to avoid null disease when possible).
 */
function heuristicFallback(rawQuery) {
  logger.warn('[Extractor] Using heuristic fallback');
  const rules = preExtractWithRules(rawQuery);
  return {
    disease: rules.disease,
    intent: rules.intent,
    context: rules.context,
    location: null,
    noise: [],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Search String Builder
// ─────────────────────────────────────────────────────────────────────────────

function buildSearchString(intent) {
  const parts = [intent.disease, ...intent.context, intent.intent]
    .filter(Boolean)
    .filter(p => p !== 'null' && p !== null)   // <-- add this
    .map(s => s.trim());
  return [...new Set(parts)].join(' ');
}
// ─────────────────────────────────────────────────────────────────────────────
// Main Export
// ─────────────────────────────────────────────────────────────────────────────

export async function extractMedicalIntent(rawQuery) {
  // Input validation
  if (!rawQuery || rawQuery.length < MIN_QUERY_LENGTH) {
    logger.warn('[Extractor] Query too short, returning empty intent');
    return {
      disease: null,
      intent: 'overview',
      context: [],
      location: null,
      noise: [],
      searchString: '',
      confidence: 0,
    };
  }

  // Step 1: Fast rules-based extraction (uses diseaseDictionary.json)
  const rules = preExtractWithRules(rawQuery);

  // Step 2: If disease confidence is high, skip LLM entirely
  if (rules.disease && rules.diseaseConfidence >= MIN_DISEASE_CONFIDENCE) {
    logger.info(`[Extractor] Rules sufficient — disease: "${rules.disease}", confidence: ${rules.diseaseConfidence}`);
    const finalIntent = {
      disease: rules.disease,
      intent: rules.intent,
      context: rules.context,
      location: null,
      noise: [],
      confidence: rules.diseaseConfidence,
    };
    const searchString = buildSearchString(finalIntent);
    return { ...finalIntent, searchString };
  }

  // Step 3: Otherwise, invoke LLM (OpenRouter → HuggingFace)
  logger.info('[Extractor] Low confidence or missing disease — invoking LLM');
  let llmResult = await llmExtraction(rawQuery);

  if (!llmResult) {
    llmResult = heuristicFallback(rawQuery);
  }

  const finalIntent = {
    disease: llmResult.disease || rules.disease,
    intent: llmResult.intent || rules.intent || 'overview',
    context: llmResult.context?.length ? llmResult.context : rules.context,
    location: llmResult.location || null,
    noise: llmResult.noise || [],
    confidence: llmResult.disease ? 0.8 : 0.3,
  };

  const searchString = buildSearchString(finalIntent);
  logger.info(`[Extractor] Final — disease: "${finalIntent.disease}", intent: ${finalIntent.intent}, search: "${searchString}"`);

  return { ...finalIntent, searchString };
}