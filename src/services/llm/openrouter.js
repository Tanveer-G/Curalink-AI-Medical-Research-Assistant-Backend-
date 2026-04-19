/**
 * openrouter.js — OpenRouter Fallback LLM Client
 *
 * Bugs fixed vs original:
 *   - OR_BASE_URL was undefined (ReferenceError on every call) → OPENROUTER_URL
 *   - env.openRouterApiKey was undefined → env.openRouterKey (matches env.js)
 */

import axios from 'axios';
import env from '../../config/env.js';
import logger from '../../utils/logger.js';

/** @constant {string} OpenRouter chat completions endpoint */
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * Calls the OpenRouter chat completions endpoint with the given prompt.
 *
 * @param {string} prompt      — Full prompt string (sent as a user message)
 * @param {object} [params]    — Optional generation parameter overrides
 * @param {string} [params.model]
 * @param {number} [params.max_tokens]
 * @param {number} [params.temperature]
 * @returns {Promise<string>}  — Generated text content string
 * @throws {Error} if the API call fails or returns an empty response
 */
export async function callOpenRouter(prompt, params = {}) {
  const model = params.model ?? env.openRouterModel ?? 'meta-llama/llama-3.2-3b-instruct:free';

  logger.debug(`[OpenRouter] Calling model: ${model}`);

  const response = await axios.post(
    OPENROUTER_URL,
    {
      model,
      messages:    [{ role: 'user', content: prompt }],
      max_tokens:  params.max_tokens  ?? 1500,
      temperature: params.temperature ?? 0.1,
    },
    {
      headers: {
        Authorization:  `Bearer ${env.openRouterKey}`,   // ✅ fix: was openRouterApiKey
        'Content-Type': 'application/json',
        'HTTP-Referer': 'http://localhost:5000',
        'X-Title':      'Curalink',
      },
      timeout: 30000,
    }
  );

  const content = response.data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response from OpenRouter');

  logger.debug(`[OpenRouter] Response received (${content.length} chars)`);
  return content;
}
