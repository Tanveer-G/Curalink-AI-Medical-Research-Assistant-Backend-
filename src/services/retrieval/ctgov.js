/**
 * ctgov.js — ClinicalTrials.gov Retrieval Service
 *
 * Uses the ClinicalTrials.gov API v2 (released 2023).
 * Supports location-aware post-filtering when a city is extracted
 * from the user's query.
 */

import axios from 'axios';
import env from '../../config/env.js';
import { normalizeCTGovStudy } from '../../utils/normalizer.js';
import logger from '../../utils/logger.js';

const BASE_URL = 'https://clinicaltrials.gov/api/v2/studies';

/**
 * Fetches clinical trial studies from ClinicalTrials.gov.
 *
 * @param {string} disease    — Primary condition (e.g. "Lung Cancer")
 * @param {string} searchTerms — Intervention/keyword terms
 * @param {string|null} location — City/region for proximity filtering
 * @returns {Promise<object[]>} — unified documents
 */
export async function fetchFromCTGov(disease, searchTerms, location = null) {
  logger.debug(`[CTGov] Searching — disease: "${disease}", terms: "${searchTerms}", location: "${location}"`);

  const params = {
    'query.cond': disease,
    'query.term': searchTerms,
    pageSize: env.maxResultsPerSource,
    // Request only fields we map in normalizer.js (reduces payload)
    fields: [
      'NCTId',
      'BriefTitle',
      'OfficialTitle',
      'BriefSummary',
      'DetailedDescription',
      'OverallStatus',
      'StartDate',
      'LeadSponsorName',
      'LocationCity',
      'LocationCountry',
    ].join(','),
    format: 'json',
  };

  // If the API supports location area filter, add it.
  // Falls back to post-processing when city names don't match.
  if (location) {
    params['filter.advanced'] = `AREA[LocationCity]${location}`;
  }

  let studies = [];

  try {
    const { data } = await axios.get(BASE_URL, {
      params,
      timeout: env.retrievalTimeoutMs,
    });
    studies = data?.studies ?? [];
  } catch (err) {
    // Location filter sometimes causes 400 — retry without it
    if (location && err.response?.status === 400) {
      logger.warn('[CTGov] Location filter caused 400 — retrying without location');
      delete params['filter.advanced'];
      const { data } = await axios.get(BASE_URL, {
        params,
        timeout: env.retrievalTimeoutMs,
      });
      studies = data?.studies ?? [];
    } else {
      throw err;
    }
  }

  logger.info(`[CTGov] Retrieved ${studies.length} studies`);

  // Post-process location filter when API filter was not used or wasn't exact
  let filtered = studies;
  if (location && !params['filter.advanced']) {
    const locationLower = location.toLowerCase();
    filtered = studies.filter((s) => {
      const locs = s?.protocolSection?.contactsLocationsModule?.locations ?? [];
      return locs.some(
        (l) =>
          l?.city?.toLowerCase().includes(locationLower) ||
          l?.country?.toLowerCase().includes(locationLower)
      );
    });

    // If location filter removes everything, fall back to all studies
    if (filtered.length === 0) {
      logger.info('[CTGov] Location filter removed all results — using unfiltered');
      filtered = studies;
    }
  }

  const unified = filtered
    .map((s) => normalizeCTGovStudy(s))
    .filter(Boolean);

  logger.info(`[CTGov] Normalized ${unified.length} studies with summaries`);
  return unified;
}
