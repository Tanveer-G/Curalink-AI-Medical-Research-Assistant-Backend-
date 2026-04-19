/**
 * testController.js — API Testing Endpoints
 *
 * Provides simple endpoints to verify external service connectivity.
 */

import { callHuggingFace } from '../services/llm/huggingface.js';
import { callOpenRouter } from '../services/llm/openrouter.js';
import logger from '../utils/logger.js';

/**
 * GET ev
 * 
 * Tests HuggingFace Inference API connectivity and token validity.
 */
/**
 * GET /api/test/huggingface
 * Tests HuggingFace Inference API using the router endpoint (chat completions).
 */
function getHuggingFaceHint(error) {
  const message = error.message.toLowerCase();
  if (message.includes('401') || message.includes('unauthorized')) {
    return 'Invalid HuggingFace token. Check HF_API_TOKEN in .env.';
  }
  if (message.includes('429')) {
    return 'Rate limited. Try again later.';
  }
  if (message.includes('model not found')) {
    return 'Model name may be incorrect. Verify provider suffix (e.g., :novita).';
  }
  if (message.includes('fetch failed') || message.includes('blob')) {
    return 'Network error — check internet or HF status at https://status.huggingface.co';
  }
  return 'Check HF_API_TOKEN and model name.';
}

// -------------------------------------------------------------------
// Test Endpoints
// -------------------------------------------------------------------

/**
 * GET /api/test/huggingface
 * Tests HuggingFace Inference API via the router endpoint (chat completions).
 */
export async function testHuggingFace(req, res) {
  const startTime = Date.now();
  const results = {
    service: 'HuggingFace',
    status: 'unknown',
    latencyMs: 0,
    modelTested: null,
    error: null,
    tokenPresent: !!process.env.HF_API_TOKEN,
  };

  try {
    const prompt = 'What is the capital of France?';
    const model = req.query.model || 'meta-llama/Llama-3.1-8B-Instruct:novita';
    results.modelTested = model;

    // Use the router endpoint with chat completions format
    const response = await fetch('https://router.huggingface.co/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.HF_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 20,
        temperature: 0,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error?.message || `HTTP ${response.status}`);
    }

    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('Empty response from HuggingFace');
    }

    results.status = 'ok';
    results.latencyMs = Date.now() - startTime;
    results.sampleResponse = content.slice(0, 100);

    logger.info(`[Test] HuggingFace OK — ${results.latencyMs}ms`);

    return res.json({ success: true, ...results });
  } catch (error) {
    results.status = 'error';
    results.latencyMs = Date.now() - startTime;
    results.error = error.message;
    results.statusCode = error.status || error.response?.status || null;

    logger.error(`[Test] HuggingFace failed: ${error.message}`);

    return res.status(500).json({
      success: false,
      ...results,
      hint: getHuggingFaceHint(error),
    });
  }
}

/**
 * GET /api/test/huggingface-embedding
 * Tests HuggingFace Inference API for embeddings (feature extraction).
 */
/**
 * GET /api/test/huggingface-embedding
 * Tests HuggingFace Router API for embeddings using the proven endpoint.
 */
export async function testHuggingFaceEmbedding(req, res) {
  const startTime = Date.now();
  const results = {
    service: 'HuggingFace Embedding (Router)',
    status: 'unknown',
    latencyMs: 0,
    modelTested: 'sentence-transformers/all-MiniLM-L6-v2',
    error: null,
    tokenPresent: !!process.env.HF_API_TOKEN,
    embeddingLength: null,
  };

  try {
    const text = req.query.text || 'This is a test sentence for embedding.';
    const url = 'https://router.huggingface.co/hf-inference/models/sentence-transformers/all-MiniLM-L6-v2/pipeline/feature-extraction';

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.HF_API_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ inputs: text.slice(0, 512) }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const embedding = await response.json();

    if (!Array.isArray(embedding) || embedding.length === 0 || typeof embedding[0] !== 'number') {
      throw new Error('Unexpected embedding format');
    }

    results.status = 'ok';
    results.latencyMs = Date.now() - startTime;
    results.embeddingLength = embedding.length;
    results.sampleEmbedding = embedding.slice(0, 5);

    logger.info(`[Test] HuggingFace Embedding OK — ${results.latencyMs}ms, dims: ${embedding.length}`);

    return res.json({ success: true, ...results });
  } catch (error) {
    results.status = 'error';
    results.latencyMs = Date.now() - startTime;
    results.error = error.message;

    logger.error(`[Test] HuggingFace Embedding failed: ${error.message}`);

    return res.status(500).json({
      success: false,
      ...results,
      hint: 'Check HF_API_TOKEN and network.',
    });
  }
}

/**
 * GET /api/test/openrouter
 * Tests OpenRouter API connectivity.
 */
export async function testOpenRouter(req, res) {
  const startTime = Date.now();
    console.log("🚀 ~ testOpenRouter ~ process.env.OPENROUTER_API_KEY:", process.env.OPENROUTER_API_KEY)
  const results = {
    service: 'OpenRouter',
    status: 'unknown',
    latencyMs: 0,
    modelTested: null,
    error: null,
    tokenPresent: !!process.env.OPENROUTER_API_KEY,
  };

  try {
    const prompt = 'What is the capital of France?';
    const model = 'google/gemma-4-26b-a4b-it:free';
    results.modelTested = model;

    const response = await callOpenRouter(prompt, {
      model,
      max_tokens: 5,
      temperature: 0,
    });

    results.status = 'ok';
    results.latencyMs = Date.now() - startTime;
    results.sampleResponse = response.slice(0, 100);

    logger.info(`[Test] OpenRouter OK — ${results.latencyMs}ms`);

    res.json({
      success: true,
      ...results,
    });
  } catch (error) {
    results.status = 'error';
    results.latencyMs = Date.now() - startTime;
    results.error = error.message;
    results.statusCode = error.response?.status || null;

    logger.error(`[Test] OpenRouter failed: ${error.message}`);

    res.status(500).json({
      success: false,
      ...results,
      hint: getOpenRouterHint(error),
    });
  }
}

/**
 * GET /api/test/all
 * Tests both LLM providers and returns combined status.
 */
export async function testAll(req, res) {
  const results = {
    huggingface: { status: 'pending' },
    openrouter: { status: 'pending' },
  };

  // Test HuggingFace
  try {
    const prompt = 'Say "OK"';
    const hfModel = req.query.hfModel || 'mistralai/Mistral-7B-Instruct-v0.3';
    const hfResponse = await callHuggingFace(prompt, {
      model: hfModel,
      max_new_tokens: 5,
      temperature: 0,
    });
    results.huggingface = {
      status: 'ok',
      model: hfModel,
      sample: hfResponse.slice(0, 50),
    };
  } catch (error) {
    results.huggingface = {
      status: 'error',
      error: error.message,
      statusCode: error.response?.status || null,
    };
  }

  // Test OpenRouter
  try {
    const prompt = 'Say "OK"';
    const orModel = req.query.orModel || process.env.OPENROUTER_MODEL || 'mistralai/mistral-7b-instruct';
    const orResponse = await callOpenRouter(prompt, {
      model: orModel,
      max_tokens: 5,
      temperature: 0,
    });
    results.openrouter = {
      status: 'ok',
      model: orModel,
      sample: orResponse.slice(0, 50),
    };
  } catch (error) {
    results.openrouter = {
      status: 'error',
      error: error.message,
      statusCode: error.response?.status || null,
    };
  }

  const overallSuccess = results.huggingface.status === 'ok' || results.openrouter.status === 'ok';

  res.status(overallSuccess ? 200 : 500).json({
    success: overallSuccess,
    services: results,
    recommendation: getRecommendation(results),
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function getHintForError(error) {
  const status = error.response?.status;
  const message = error.message.toLowerCase();

  if (status === 401 || status === 403) {
    return 'Invalid or expired HuggingFace token. Generate a new one at https://huggingface.co/settings/tokens';
  }
  if (status === 429) {
    return 'Rate limited. Wait a few minutes or use a different model.';
  }
  if (message.includes('fetch') || message.includes('blob')) {
    return 'Network error — check your internet connection or HF API status at https://status.huggingface.co';
  }
  if (message.includes('timeout')) {
    return 'Request timed out. The model may be cold-starting (free tier). Try again.';
  }
  return 'Check your HF_API_TOKEN and model name. Free tier models: mistralai/Mistral-7B-Instruct-v0.3, google/flan-t5-small';
}

function getOpenRouterHint(error) {
  const status = error.response?.status;
  if (status === 401 || status === 403) {
    return 'Invalid OpenRouter API key. Check https://openrouter.ai/settings/keys';
  }
  if (status === 404) {
    return 'Model not found. Try "mistralai/mistral-7b-instruct" or "meta-llama/llama-3.2-3b-instruct"';
  }
  if (status === 402) {
    return 'Out of credits. Free tier resets daily, or add payment method.';
  }
  return 'Check your OPENROUTER_API_KEY and model name.';
}

function getRecommendation(results) {
  if (results.huggingface.status === 'ok') {
    return 'HuggingFace is working — use as primary.';
  }
  if (results.openrouter.status === 'ok') {
    return 'OpenRouter is working — use as fallback.';
  }
  return 'Both providers are down. The system will use heuristic fallback. Ensure diseaseDictionary.json is populated.';
}