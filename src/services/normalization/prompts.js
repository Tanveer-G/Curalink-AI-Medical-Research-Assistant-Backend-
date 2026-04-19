/**
 * Prompt templates for the Retrieval Normalization Layer.
 * Kept separate from logic to make iteration fast without touching business code.
 */

/**
 * Builds the Mistral-style [INST] prompt that extracts structured
 * medical intent from a raw user query.
 *
 * @param {string} userQuery
 * @returns {string}
 */
export function buildExtractionPrompt(userQuery) {
  return `[INST] You are a medical NLP system. Extract structured medical research intent from the user query below.

RULES:
- Return ONLY a single valid JSON object — no prose, no markdown, no code fences.
- "disease" must be a canonical medical condition name (e.g. "Lung Cancer", not "lung cancer problem").
- "intent" must be one of: treatment, causes, prognosis, prevention, overview.
- "context" is a list of relevant medical keywords (drugs, biomarkers, interventions).
- "location" is the city/country if mentioned, else null.
- "noise" contains irrelevant fragments (greetings, filler words, location if captured above).

Query: "${userQuery}"

Output schema (return ONLY this JSON):
{
  "disease": "string | null",
  "intent": "treatment | causes | prognosis | prevention | overview",
  "context": ["list", "of", "key", "medical", "terms"],
  "location": "string | null",
  "noise": ["list", "of", "irrelevant", "words"]
} [/INST]`;
}

/**
 * Constructs the synthesis prompt passed to the LLM for final answer generation.
 *
 * @param {object} params
 * @param {string} params.contextString   — formatted top-N documents
 * @param {string} params.disease
 * @param {string} params.intent
 * @param {string[]} params.contextTerms
 * @returns {string}
 */
export function buildSynthesisPrompt({ contextString, disease, intent, contextTerms }) {
  const focus = contextTerms.join(', ') || disease;

  return `[INST] ### SYSTEM ###
You are Curalink, an evidence-based medical research assistant. Answer ONLY from the provided context documents below. Format your entire output as strict JSON conforming to the schema. Never invent facts. If the context lacks sufficient information for a field, use "Insufficient evidence in provided literature." for that field.

### CONTEXT (Top Research Items) ###
${contextString}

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
