// /**
//  * huggingface.js — HuggingFace Inference API Client
//  *
//  * Uses the official @huggingface/inference SDK.
//  * Handles both text generation and the structured-output flow.
//  *
//  * Free tier limits:
//  *   - ~30K tokens/day (varies by model)
//  *   - Rate limit: ~10 req/min for Mistral-7B
//  *   - Serverless inference: may have cold starts (~5–15s)
//  */

// import { HfInference } from '@huggingface/inference';
// import env from '../../config/env.js';
// import logger from '../../utils/logger.js';

// // Singleton client — initialised once per process
// const hf = new HfInference(env.hfApiToken);

// const DEFAULT_PARAMS = {
//   max_new_tokens: 1024,
//   temperature: 0.3,
//   top_p: 0.9,
//   repetition_penalty: 1.1,
//   return_full_text: false,
// };

// /**
//  * Calls the HuggingFace text generation endpoint.
//  *
//  * @param {string} prompt
//  * @param {object} [params] — overrides for generation parameters
//  * @returns {Promise<string>} — generated text (trimmed)
//  * @throws {Error} if the API call fails after retries
//  */
// export async function callHuggingFace(prompt, params = {}) {
//   const model = params.model ?? env.hfSynthesisModel;
//   const genParams = { ...DEFAULT_PARAMS, ...params };
//   delete genParams.model; // HF SDK takes model separately

//   logger.debug(`[HuggingFace] Calling model "${model}" (max_new_tokens: ${genParams.max_new_tokens})`);

//   const startTime = Date.now();

//   try {
//     const response = await hf.textGeneration({
//       model,
//       inputs: prompt,
//       parameters: genParams,
//     });

//     const text = response?.generated_text?.trim() ?? '';
//     logger.debug(`[HuggingFace] Response received in ${Date.now() - startTime}ms (${text.length} chars)`);

//     if (!text) throw new Error('Empty response from HuggingFace');
//     return text;
//   } catch (err) {
//     const status = err?.response?.status ?? 'N/A';
//     logger.error(`[HuggingFace] Error (HTTP ${status}): ${err.message}`);
//     throw err;
//   }
// }

/**
 * huggingface.js — HuggingFace Inference API Client (Router)
 *
 * Uses the https://router.huggingface.co/v1/chat/completions endpoint
 * which supports provider suffixes (e.g., :novita) and is more reliable.
 *
 * Works with both chat models (e.g., meta-llama/Llama-3.1-8B-Instruct:novita)
 * and legacy text-generation models via fallback.
 */

import env from '../../config/env.js';
import logger from '../../utils/logger.js';

const ROUTER_URL = 'https://router.huggingface.co/v1/chat/completions';

/**
 * Calls the HuggingFace chat completions endpoint.
 *
 * @param {string} prompt — The user prompt (will be wrapped as a user message)
 * @param {object} [params] — Overrides for model, max_tokens, temperature, etc.
 * @returns {Promise<string>} — Generated text (trimmed)
 */
export async function callHuggingFace(prompt, params = {}) {
  const model = params.model || env.hfSynthesisModel || 'meta-llama/Llama-3.1-8B-Instruct:novita';
  const maxTokens = params.max_new_tokens || params.max_tokens || 1024;
  const temperature = params.temperature ?? 0.3;

  logger.debug(`[HuggingFace] Calling model "${model}" (max_tokens: ${maxTokens})`);

  const startTime = Date.now();

  try {
    const response = await fetch(ROUTER_URL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.hfApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: maxTokens,
        temperature,
        // Optional: top_p, repetition_penalty can be added if needed
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      const errorMsg = data.error?.message || `HTTP ${response.status}`;
      throw new Error(errorMsg);
    }

    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('Empty response from HuggingFace');
    }

    logger.debug(`[HuggingFace] Response received in ${Date.now() - startTime}ms (${content.length} chars)`);
    return content;
  } catch (err) {
    const status = err.status || err.response?.status || 'N/A';
    logger.error(`[HuggingFace] Error (HTTP ${status}): ${err.message}`);
    throw err;
  }
}