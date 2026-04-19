/**
 * pubmed.js — PubMed Retrieval Service
 *
 * Uses NCBI E-utilities:
 *   1. esearch  → get matching PMIDs
 *   2. efetch   → get full XML records for those PMIDs
 *   3. normalizer → convert to unified schema
 */

import axios from 'axios';
import { parseStringPromise } from 'xml2js';
import env from '../../config/env.js';
import { normalizePubMedArticle } from '../../utils/normalizer.js';
import logger from '../../utils/logger.js';

const ESEARCH_URL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
const EFETCH_URL  = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi';

/** Shared base params that NCBI requires for all requests */
const ncbiBase = () => ({
  tool: 'curalink',
  email: env.ncbiEmail,
  ...(env.ncbiApiKey ? { api_key: env.ncbiApiKey } : {}),
});

/**
 * Fetches PMIDs from PubMed for a given search term.
 *
 * @param {string} term
 * @param {number} retmax
 * @returns {Promise<string[]>} — list of PMIDs
 */
async function esearch(term, retmax) {
  const { data } = await axios.get(ESEARCH_URL, {
    params: {
      ...ncbiBase(),
      db: 'pubmed',
      term,
      retmax,
      sort: 'relevance',
      retmode: 'json',
      usehistory: 'n',
    },
    timeout: env.retrievalTimeoutMs,
  });

  return data?.esearchresult?.idlist ?? [];
}

/**
 * Fetches full article XML for a list of PMIDs.
 *
 * @param {string[]} pmids
 * @returns {Promise<object[]>} — raw parsed XML article objects
 */
async function efetch(pmids) {
  if (pmids.length === 0) return [];

  const { data: xml } = await axios.get(EFETCH_URL, {
    params: {
      ...ncbiBase(),
      db: 'pubmed',
      id: pmids.join(','),
      retmode: 'xml',
      rettype: 'abstract',
    },
    timeout: env.retrievalTimeoutMs,
  });

  const parsed = await parseStringPromise(xml, { explicitArray: true });
  return parsed?.PubmedArticleSet?.PubmedArticle ?? [];
}

/**
 * Main entry point for PubMed retrieval.
 * Implements automatic fallback: if the full search returns 0 results,
 * retry with just the disease term for broader coverage.
 *
 * @param {string} searchString — combined disease + context string
 * @param {string} [diseaseFallback] — used in retry
 * @returns {Promise<object[]>} — unified documents
 */
export async function fetchFromPubMed(searchString, diseaseFallback) {
  const retmax = env.maxResultsPerSource;

  // ── Build precise query with disease field tag (title/abstract) ───────────
  const diseaseTerm = diseaseFallback?.includes(' ') 
    ? `"${diseaseFallback}"[tiab]` 
    : `${diseaseFallback}[tiab]`;
  const preciseTerm = `${diseaseTerm} AND ${searchString}`;

  logger.debug(`[PubMed] Searching: "${preciseTerm}"`);
  let pmids = await esearch(preciseTerm, retmax);

  // Retry with broader term if narrow query yields few results
  if (pmids.length < 5 && diseaseFallback && diseaseFallback !== searchString) {
    logger.info(`[PubMed] Narrow query returned ${pmids.length} results — retrying with fallback: "${diseaseFallback}"`);
    pmids = await esearch(diseaseFallback, retmax);
  }

  if (pmids.length === 0) {
    logger.warn('[PubMed] No PMIDs found');
    return [];
  }

  logger.info(`[PubMed] Fetching ${pmids.length} articles`);
  const articles = await efetch(pmids);

  const unified = articles
    .map((a, i) => normalizePubMedArticle(a, i))
    .filter(Boolean);

  logger.info(`[PubMed] Normalized ${unified.length} articles with abstracts`);
  return unified;
}