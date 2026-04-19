/**
 * orchestrator.js — Retrieval Orchestrator
 *
 * Fires all three retrieval services in parallel (Promise.allSettled),
 * merges their results, deduplicates, and returns a single unified
 * candidate pool for the ranking stage.
 *
 * Design decisions:
 *   - Promise.allSettled: partial results are still useful — a single
 *     source failure should NOT abort the whole query.
 *   - Per-source timeout is enforced by axios (env.retrievalTimeoutMs).
 *   - Deduplication runs AFTER merge to avoid cross-source blind spots.
 */

import { fetchFromPubMed } from './pubmed.js';
import { fetchFromOpenAlex } from './openalex.js';
import { fetchFromCTGov } from './ctgov.js';
import { deduplicateDocs } from '../../utils/deduplicator.js';
import logger from '../../utils/logger.js';

/**
 * @typedef {Object} OrchestratorResult
 * @property {object[]} documents     — Deduplicated unified document pool
 * @property {object}   sourceCounts  — How many docs came from each source
 */

/**
 * Runs all retrieval sources in parallel and returns merged, deduplicated docs.
 *
 * @param {object} params
 * @param {string}      params.searchString  — Composed query (disease + context + intent)
 * @param {string}      params.disease       — Clean disease name for PubMed fallback & CTGov
 * @param {string[]}    params.context       — Key medical terms for search enrichment
 * @param {string|null} params.location      — City/country if extracted from query
 * @returns {Promise<OrchestratorResult>}
 */
export async function orchestrateRetrieval({ searchString, disease, context, location }) {
  const contextStr = context.join(' ');

  logger.info(`[Orchestrator] Starting parallel retrieval for: "${searchString}"`);
  const startTime = Date.now();

  // ── Fire all sources concurrently ─────────────────────────────────────────
  const [pubmedResult, openAlexResult, ctGovResult] = await Promise.allSettled([
    fetchFromPubMed(searchString, disease),
    fetchFromOpenAlex(searchString),
    fetchFromCTGov(disease, contextStr || searchString, location),
  ]);

  // ── Collect results & log failures ────────────────────────────────────────
  const sourceCounts = { PubMed: 0, OpenAlex: 0, ClinicalTrials: 0 };
  const allDocs = [];

  if (pubmedResult.status === 'fulfilled') {
    sourceCounts.PubMed = pubmedResult.value.length;
    allDocs.push(...pubmedResult.value);
  } else {
    logger.error(`[Orchestrator] PubMed failed: ${pubmedResult.reason?.message}`);
  }

  if (openAlexResult.status === 'fulfilled') {
    sourceCounts.OpenAlex = openAlexResult.value.length;
    allDocs.push(...openAlexResult.value);
  } else {
    logger.error(`[Orchestrator] OpenAlex failed: ${openAlexResult.reason?.message}`);
  }

  if (ctGovResult.status === 'fulfilled') {
    sourceCounts.ClinicalTrials = ctGovResult.value.length;
    allDocs.push(...ctGovResult.value);
  } else {
    logger.error(`[Orchestrator] ClinicalTrials failed: ${ctGovResult.reason?.message}`);
  }

  const totalRaw = allDocs.length;
  logger.info(
    `[Orchestrator] Raw retrieved: ${totalRaw} ` +
      `(PubMed: ${sourceCounts.PubMed}, OpenAlex: ${sourceCounts.OpenAlex}, CT: ${sourceCounts.ClinicalTrials})`
  );

  // ── Deduplicate ──────────────────────────────────────────────────────────
  const documents = deduplicateDocs(allDocs);
  logger.info(
    `[Orchestrator] After deduplication: ${documents.length} unique documents ` +
      `(removed ${totalRaw - documents.length} duplicates) — ` +
      `${Date.now() - startTime}ms`
  );

  return { documents, sourceCounts, totalRaw };
}
