/**
 * openalex.js — OpenAlex Retrieval Service
 *
 * Queries the OpenAlex /works endpoint for academic papers.
 * Uses the "polite pool" by supplying an email in the User-Agent header,
 * which grants higher rate limits at no cost.
 *
 * CRITICAL: We request only specific fields via `select=` to dramatically
 * reduce payload size (OpenAlex works can be multi-MB without this).
 */

import axios from 'axios';
import env from '../../config/env.js';
import { normalizeOpenAlexWork } from '../../utils/normalizer.js';
import logger from '../../utils/logger.js';

const BASE_URL = 'https://api.openalex.org/works';

// Only fetch the fields we actually use — critical for performance
const SELECTED_FIELDS = [
  'id',
  'doi',
  'title',
  'publication_date',
  'abstract_inverted_index',
  'primary_location',
  'open_access',
  'authorships',
  'relevance_score',
].join(',');

/**
 * Fetches works from OpenAlex matching the search string.
 *
 * @param {string} searchString
 * @returns {Promise<object[]>} — unified documents
 */
export async function fetchFromOpenAlex(searchString) {
  logger.debug(`[OpenAlex] Searching: "${searchString}"`);

  const params = {
    search: searchString,
    'per-page': env.maxResultsPerSource,
    sort: 'relevance_score:desc',
    select: SELECTED_FIELDS,
    // Polite pool: sending email in mailto avoids anonymous rate limits
    mailto: env.openAlexEmail,
    // Only return works with abstracts (filter out ~60% of noise)
    filter: 'has_abstract:true',
  };

  const { data } = await axios.get(BASE_URL, {
    params,
    headers: {
      'User-Agent': `Curalink/1.0 (mailto:${env.openAlexEmail})`,
    },
    timeout: env.retrievalTimeoutMs,
  });

  const works = data?.results ?? [];
  logger.info(`[OpenAlex] Retrieved ${works.length} works`);

  const unified = works
    .map((w) => normalizeOpenAlexWork(w))
    .filter(Boolean);

  logger.info(`[OpenAlex] Normalized ${unified.length} works with abstracts`);
  return unified;
}
