/**
 * normalizer.js
 *
 * Pure functions that transform raw API responses from PubMed, OpenAlex,
 * and ClinicalTrials.gov into the unified internal document schema.
 *
 * Unified Document Schema:
 * {
 *   sourceId: string,     // Prefixed: "pubmed_12345"
 *   source:   string,     // "PubMed" | "OpenAlex" | "ClinicalTrials"
 *   title:    string,
 *   abstract: string,     // Items without abstracts are DISCARDED
 *   authors:  string,
 *   year:     number|null,
 *   url:      string,
 *   doi:      string|null,
 *   rawScore: number,
 *   journal:  string|null,
 * }
 */

import { reconstructAbstract } from './abstractReconstructor.js';

// ─── PubMed ────────────────────────────────────────────────────────────────

/**
 * Normalizes a single parsed PubMed article (from xml2js output).
 *
 * @param {object} article — PubMedArticle node from xml2js
 * @param {number} index   — used as a fallback raw score
 * @returns {UnifiedDoc|null}
 */
export function normalizePubMedArticle(article, index = 0) {
  try {
    const medline = article?.MedlineCitation?.[0];
    const articleNode = medline?.Article?.[0];
    if (!articleNode) return null;

    const pmid = medline?.PMID?.[0]?._ ?? medline?.PMID?.[0] ?? null;
    if (!pmid) return null;

    const title = articleNode?.ArticleTitle?.[0] ?? '';

    // Abstract may be a string or an array of structured sections
    let abstract = '';
    const abstractNode = articleNode?.Abstract?.[0]?.AbstractText;
    if (Array.isArray(abstractNode)) {
      abstract = abstractNode
        .map((node) => (typeof node === 'string' ? node : node?._ ?? ''))
        .join(' ');
    }

    if (!abstract.trim()) return null; // Discard items without abstract

    // Authors
    const authorList = articleNode?.AuthorList?.[0]?.Author ?? [];
    const authors = authorList
      .slice(0, 3)
      .map((a) => `${a?.LastName?.[0] ?? ''} ${a?.ForeName?.[0]?.[0] ?? ''}`.trim())
      .filter(Boolean)
      .join(', ');
    const authorStr = authorList.length > 3 ? `${authors}, et al.` : authors;

    // Year
    const pubDate = articleNode?.Journal?.[0]?.JournalIssue?.[0]?.PubDate?.[0];
    const year = parseInt(pubDate?.Year?.[0] ?? pubDate?.MedlineDate?.[0] ?? '0', 10) || null;

    // DOI
    const idList = articleNode?.ELocationID ?? [];
    const doi =
      idList.find((id) => id?.$?.EIdType === 'doi')?._ ??
      null;

    // Journal
    const journal = articleNode?.Journal?.[0]?.Title?.[0] ?? null;

    return {
      sourceId: `pubmed_${pmid}`,
      source: 'PubMed',
      title: typeof title === 'string' ? title : title?._ ?? '',
      abstract: abstract.trim(),
      authors: authorStr,
      year,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      doi: doi ? doi.toLowerCase() : null,
      rawScore: 1 / (index + 1), // Rank-based score (position 0 = most relevant)
      journal,
    };
  } catch {
    return null;
  }
}

// ─── OpenAlex ──────────────────────────────────────────────────────────────

/**
 * Normalizes a single OpenAlex work object.
 *
 * @param {object} work
 * @returns {UnifiedDoc|null}
 */
export function normalizeOpenAlexWork(work) {
  try {
    if (!work?.id) return null;

    const abstract = reconstructAbstract(work.abstract_inverted_index);
    if (!abstract.trim()) return null;

    const workId = work.id.replace('https://openalex.org/', '');
    const doi = work.doi
      ? work.doi.replace('https://doi.org/', '').toLowerCase()
      : null;

    // Authors from authorships array
    const authorships = work.authorships ?? [];
    const authors = authorships
      .slice(0, 3)
      .map((a) => a?.author?.display_name ?? '')
      .filter(Boolean)
      .join(', ');
    const authorStr = authorships.length > 3 ? `${authors}, et al.` : authors;

    const year = work.publication_date
      ? parseInt(work.publication_date.slice(0, 4), 10)
      : null;

    const journal =
      work.primary_location?.source?.display_name ?? null;

    const url =
      work.primary_location?.landing_page_url ??
      work.primary_location?.pdf_url ??
      `https://openalex.org/${workId}`;

    return {
      sourceId: `openalex_${workId}`,
      source: 'OpenAlex',
      title: work.title ?? '',
      abstract: abstract.trim(),
      authors: authorStr,
      year,
      url,
      doi,
      rawScore: work.relevance_score ?? 0,
      journal,
    };
  } catch {
    return null;
  }
}

// ─── ClinicalTrials.gov ────────────────────────────────────────────────────

/**
 * Normalizes a single ClinicalTrials.gov study object (API v2).
 *
 * @param {object} study
 * @returns {UnifiedDoc|null}
 */
export function normalizeCTGovStudy(study) {
  try {
    const proto = study?.protocolSection;
    if (!proto) return null;

    const nctId = proto?.identificationModule?.nctId ?? null;
    if (!nctId) return null;

    const title =
      proto?.identificationModule?.officialTitle ??
      proto?.identificationModule?.briefTitle ??
      '';

    // Use briefSummary as abstract
    const abstract =
      proto?.descriptionModule?.briefSummary ??
      proto?.descriptionModule?.detailedDescription ??
      '';

    if (!abstract.trim()) return null;

    // Location
    const locations = proto?.contactsLocationsModule?.locations ?? [];
    const locationStr = locations
      .slice(0, 2)
      .map((l) => [l.city, l.country].filter(Boolean).join(', '))
      .join('; ');

    const status =
      proto?.statusModule?.overallStatus ?? 'Unknown';

    const startYear = proto?.statusModule?.startDateStruct?.date
      ? parseInt(proto.statusModule.startDateStruct.date.slice(0, 4), 10)
      : null;

    // Sponsor as "author"
    const sponsor =
      proto?.sponsorCollaboratorsModule?.leadSponsor?.name ?? '';

    return {
      sourceId: `ctgov_${nctId}`,
      source: 'ClinicalTrials',
      title,
      abstract: abstract.trim(),
      authors: sponsor,
      year: startYear,
      url: `https://clinicaltrials.gov/study/${nctId}`,
      doi: null,
      rawScore: 0.5, // CT.gov studies don't have a relevance score
      journal: null,
      // Extra fields for clinical trials section of LLM response
      nctId,
      status,
      location: locationStr,
    };
  } catch {
    return null;
  }
}
