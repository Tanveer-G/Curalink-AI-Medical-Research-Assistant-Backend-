/**
 * abstractReconstructor.js
 *
 * OpenAlex returns abstracts as an inverted index:
 *   { "word": [position, position, ...], ... }
 *
 * This util reconstructs the original abstract string by placing
 * each word at its correct position(s) and joining them.
 */

/**
 * Reconstructs a plain-text abstract from an OpenAlex inverted index.
 *
 * @param {Record<string, number[]>|null|undefined} invertedIndex
 * @returns {string} — Empty string if the index is missing or malformed.
 */
export function reconstructAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';

  // Build a flat array of [position, word] pairs
  const pairs = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    for (const pos of positions) {
      if (typeof pos === 'number') {
        pairs.push([pos, word]);
      }
    }
  }

  if (pairs.length === 0) return '';

  // Sort by position to restore original word order
  pairs.sort((a, b) => a[0] - b[0]);

  // Create a sparse array and fill it
  const maxPos = pairs[pairs.length - 1][0];
  const words = new Array(maxPos + 1).fill('');
  for (const [pos, word] of pairs) {
    words[pos] = word;
  }

  // Join with spaces, collapse multiple spaces
  return words.join(' ').replace(/\s{2,}/g, ' ').trim();
}
