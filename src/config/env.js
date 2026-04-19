/**
 * env.js — Centralised environment config with fail-fast validation.
 *
 * Changes vs original:
 *   - Added openRouterApiKey as alias for openRouterKey (backward compat)
 *   - Added citationGuardThreshold (was hardcoded in citationGuard.js)
 *   - Added hfEmbeddingModel for Supabase vector service
 *   - Improved boolean parsing for SUPABASE vars
 */

import dotenv from 'dotenv';
dotenv.config();

const required = ['MONGODB_URI', 'HF_API_TOKEN'];

for (const key of required) {
  if (!process.env[key]) {
    console.error(`[ENV] FATAL: Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const env = {
  port:    parseInt(process.env.PORT    ?? '5000', 10),
  nodeEnv: process.env.NODE_ENV         ?? 'development',
  isDev:  (process.env.NODE_ENV         ?? 'development') === 'development',

  mongoUri: process.env.MONGODB_URI,

  // ── HuggingFace ───────────────────────────────────────────────────────
  hfApiToken:          process.env.HF_API_TOKEN,
  hfNormalizationModel: process.env.HF_NORMALIZATION_MODEL ?? 'mistralai/Mistral-7B-Instruct-v0.3',
  hfSynthesisModel:    process.env.HF_SYNTHESIS_MODEL      ?? 'mistralai/Mistral-7B-Instruct-v0.3',
  /** Model used to generate vector embeddings for semantic search */
  hfEmbeddingModel:    process.env.HF_EMBEDDING_MODEL      ?? 'sentence-transformers/all-MiniLM-L6-v2',

  // ── OpenRouter (fallback LLM) ─────────────────────────────────────────
  /** Primary key used throughout codebase */
  openRouterKey:   process.env.OPENROUTER_API_KEY ?? '',
  /** Alias kept for backward compatibility */
  openRouterApiKey: process.env.OPENROUTER_API_KEY ?? '',
  openRouterModel: process.env.OPENROUTER_MODEL   ?? 'meta-llama/llama-3.2-3b-instruct:free',

  // ── External source APIs ──────────────────────────────────────────────
  ncbiApiKey:     process.env.NCBI_API_KEY       ?? '',
  ncbiEmail:      process.env.NCBI_EMAIL         ?? 'curalink@example.com',
  openAlexEmail:  process.env.OPENALEX_EMAIL     ?? 'curalink@example.com',

  // ── Supabase (optional — vector reranking) ────────────────────────────
  supabaseUrl: process.env.SUPABASE_URL ?? '',
  supabaseKey: process.env.SUPABASE_KEY ?? '',

  // ── Rate limiting ─────────────────────────────────────────────────────
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? '60000', 10),
  rateLimitMax:      parseInt(process.env.RATE_LIMIT_MAX       ?? '30',    10),

  // ── Retrieval tuning ──────────────────────────────────────────────────
  maxResultsPerSource: parseInt(process.env.MAX_RESULTS_PER_SOURCE ?? '50', 10),
  topKForLLM:          parseInt(process.env.TOP_K_FOR_LLM          ?? '15', 10),
  topKFinalOutput:     parseInt(process.env.TOP_K_FINAL_OUTPUT      ?? '8',  10),
  retrievalTimeoutMs:  parseInt(process.env.RETRIEVAL_TIMEOUT_MS    ?? '7000', 10),

  // ── Citation guardrail ────────────────────────────────────────────────
  /** Dice-similarity threshold below which an insight is rejected (0–1) */
  citationGuardThreshold: parseFloat(process.env.CITATION_GUARD_THRESHOLD ?? '0.2'),

  // ── Semantic reranking blend ──────────────────────────────────────────
  /** Weight given to semantic score vs heuristic score (0–1) */
  semanticBlendWeight: parseFloat(process.env.SEMANTIC_BLEND_WEIGHT ?? '0.6'),
};

export default env;
