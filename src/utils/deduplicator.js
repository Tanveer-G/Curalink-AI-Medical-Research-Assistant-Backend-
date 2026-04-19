/**
 * deduplicator.js
 *
 * Removes duplicate documents from the merged retrieval pool.
 *
 * Deduplication strategy (in priority order):
 *   1. DOI (case-insensitive exact match)
 *   2. Normalised title (lowercase, strip punctuation, whitespace collapsed)
 *
 * Conflict resolution:
 *   - Keep the entry with the LONGER abstract (more information).
 *   - When abstract length is equal, prefer by source: PubMed > OpenAlex > ClinicalTrials.
 */

const SOURCE_PRIORITY = { PubMed: 3, OpenAlex: 2, ClinicalTrials: 1 };

/**
 * Normalises a title for fuzzy matching.
 * @param {string} title
 * @returns {string}
 */
function normaliseTitle(title) {
  return (title ?? '')
    .toLowerCase()
    .replace(/[^\w\s]/g, '') // strip punctuation
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolves which of two duplicate documents to keep.
 * @param {object} existing
 * @param {object} incoming
 * @returns {object} the preferred document
 */
function preferredDoc(existing, incoming) {
  // 1. Longer abstract wins
  if ((incoming.abstract?.length ?? 0) > (existing.abstract?.length ?? 0)) {
    return incoming;
  }
  if ((existing.abstract?.length ?? 0) > (incoming.abstract?.length ?? 0)) {
    return existing;
  }
  // 2. Higher source priority wins
  const existingPriority = SOURCE_PRIORITY[existing.source] ?? 0;
  const incomingPriority = SOURCE_PRIORITY[incoming.source] ?? 0;
  return incomingPriority > existingPriority ? incoming : existing;
}

/**
 * Deduplicates an array of unified documents.
 *
 * @param {object[]} docs — Array of unified documents from normalizer.js
 * @returns {object[]} — Deduplicated array
 */
export function deduplicateDocs(docs) {
  /** @type {Map<string, object>} keyed by canonical identifier */
  const doiMap = new Map();    // doi → doc
  const titleMap = new Map();  // normalised_title → doc

  for (const doc of docs) {
    const doi = doc.doi?.toLowerCase() ?? null;
    const normTitle = normaliseTitle(doc.title);

    // ── DOI collision ───────────────────────────────────────────────────────
    if (doi) {
      if (doiMap.has(doi)) {
        doiMap.set(doi, preferredDoc(doiMap.get(doi), doc));
        // Also sync the title map to point to the winner
        titleMap.set(normaliseTitle(doiMap.get(doi).title), doiMap.get(doi));
        continue;
      }
      doiMap.set(doi, doc);
    }

    // ── Title collision ──────────────────────────────────────────────────────
    if (normTitle) {
      if (titleMap.has(normTitle)) {
        const winner = preferredDoc(titleMap.get(normTitle), doc);
        titleMap.set(normTitle, winner);
        // Keep DOI map consistent
        if (winner.doi) doiMap.set(winner.doi.toLowerCase(), winner);
        continue;
      }
      titleMap.set(normTitle, doc);
    }
  }

  // Merge: collect all unique docs
  // DOI map is the authority; title map covers DOI-less entries.
  const seen = new Set();
  const result = [];

  const addDoc = (d) => {
    const key = d.sourceId;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(d);
    }
  };

  for (const doc of doiMap.values()) addDoc(doc);
  for (const doc of titleMap.values()) addDoc(doc);

  return result;
}
