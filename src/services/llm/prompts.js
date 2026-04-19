// /**
//  * prompts.js — LLM Synthesis Prompt Builder
//  *
//  * Assembles the full context string passed to the LLM for final answer
//  * generation. Keeping this in its own module allows prompt engineering
//  * iterations without touching business logic.
//  */

// import env from '../../config/env.js';

// /**
//  * Converts the top-K ranked documents into a numbered context block
//  * for inclusion in the LLM prompt.
//  *
//  * Format per document:
//  *   [1] TITLE (SOURCE, YEAR)
//  *   ID: sourceId
//  *   Authors: ...
//  *   Abstract: ...
//  *
//  * @param {object[]} docs — ranked documents (top K)
//  * @returns {string}
//  */
// export function buildContextString(docs) {
//   return docs
//     .map((doc, i) => {
//       const header = `[${i + 1}] ${doc.title} (${doc.source}, ${doc.year ?? 'n.d.'})`;
//       const id     = `ID: ${doc.sourceId}`;
//       const author = doc.authors ? `Authors: ${doc.authors}` : '';
//       const url    = `URL: ${doc.url}`;
//       const abs    = `Abstract: ${doc.abstract}`;
//       return [header, id, author, url, abs].filter(Boolean).join('\n');
//     })
//     .join('\n\n---\n\n');
// }

// /**
//  * Builds the complete synthesis prompt sent to the LLM.
//  *
//  * @param {object} params
//  * @param {object[]} params.rankedDocs    — top-K documents from heuristics
//  * @param {string}   params.disease
//  * @param {string}   params.intent
//  * @param {string[]} params.contextTerms
//  * @returns {string}
//  */
// export function buildSynthesisPrompt({ rankedDocs, disease, intent, contextTerms }) {
//   const contextString = buildContextString(rankedDocs);
//   const focus = contextTerms.join(', ') || disease;
//   const topK = env.topKForLLM;

//   return `[INST] ### SYSTEM ###
// You are Curalink, an evidence-based medical research assistant. Your ONLY source of truth is the ${topK} context documents below. Never introduce facts not present in the context. Format your entire response as a single valid JSON object. Strings must not exceed the character limits specified.

// ### CONTEXT (${rankedDocs.length} Research Items) ###
// ${contextString}

// ### USER INTENT ###
// Disease: ${disease}
// Intent: ${intent}
// Focus Terms: ${focus}

// ### OUTPUT JSON SCHEMA (return ONLY valid JSON — no markdown, no prose outside the object) ###
// {
//   "conditionOverview": "string — max 150 words; synthesize the condition's relevance to the intent using the most recent/highly-ranked documents",
//   "researchInsights": [
//     {
//       "finding": "string — one clear, specific finding from the literature",
//       "citationId": "exact sourceId string from context (e.g. pubmed_12345)",
//       "snippet": "verbatim phrase from that document's abstract that supports the finding"
//     }
//   ],
//   "clinicalTrials": [
//     {
//       "nctId": "string",
//       "title": "string",
//       "status": "string",
//       "location": "string",
//       "url": "string"
//     }
//   ],
//   "disclaimer": "This is AI-generated research synthesis for informational purposes only. It is not a substitute for professional medical advice, diagnosis, or treatment. Always consult a qualified healthcare provider."
// } [/INST]`;
// }

/**
 * Constructs the synthesis prompt passed to the LLM for final answer generation.
 *
 * @param {object} params
 * @param {string} [params.contextString]   — pre-formatted context string (optional)
 * @param {Array}  [params.rankedDocs]      — array of documents (optional, used if contextString missing)
 * @param {string} params.disease
 * @param {string} params.intent
 * @param {string[]} params.contextTerms
 * @returns {string}
 */
export function buildSynthesisPrompt({ contextString, rankedDocs, disease, intent, contextTerms }) {
  // If contextString not provided, build it from rankedDocs
  let finalContextString = contextString;
  if (!finalContextString && Array.isArray(rankedDocs)) {
    finalContextString = rankedDocs.map((doc, i) => 
      `[${i+1}] Source: ${doc.source} | ID: ${doc.sourceId}\n` +
      `Title: ${doc.title}\n` +
      `Year: ${doc.year || 'N/A'}\n` +
      `Abstract: ${doc.abstract?.slice(0, 500) || 'No abstract'}\n`
    ).join('\n---\n');
  }
  
  const focus = contextTerms?.join(', ') || disease;

  return `[INST] ### SYSTEM ###
You are Curalink, an evidence-based medical research assistant. Answer ONLY from the provided context documents below. Format your entire output as strict JSON conforming to the schema. Never invent facts. If the context lacks sufficient information for a field, use "Insufficient evidence in provided literature." for that field.

### CONTEXT (Top Research Items) ###
${finalContextString || 'No context available.'}

### USER INTENT ###
Disease: ${disease}
Intent: ${intent}
Focus Terms: ${focus}

### OUTPUT JSON SCHEMA ###
Return ONLY valid JSON — no markdown, no prose outside the JSON object:
{
  "conditionOverview": "string (max 150 words overview of the condition based on the most recent/cited paper in context)",
  "researchInsights": [
    {
      "finding": "string (one clear sentence key finding)",
      "citationId": "sourceId from context exactly as given",
      "snippet": "A short verbatim or near-verbatim phrase from that abstract supporting this finding"
    }
  ],
  "clinicalTrials": [
    {
      "nctId": "NCT...",
      "title": "string",
      "status": "string",
      "location": "string",
      "url": "string"
    }
  ],
  "disclaimer": "This is AI-generated research synthesis for informational purposes only, not a substitute for professional medical advice, diagnosis, or treatment."
} [/INST]`;
}