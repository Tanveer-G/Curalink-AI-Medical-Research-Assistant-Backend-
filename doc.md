# Curalink Backend Documentation
### *Complete Walkthrough – From Endpoint to Response (v1.0)*

## 📌 System Architecture Overview

The Curalink backend is a Node.js/Express application following a modular service‑oriented architecture. It accepts a raw user query, extracts medical intent, retrieves research from three external APIs, ranks the results, optionally re‑ranks via vector similarity, synthesises a response using an LLM (with fallback), applies anti‑hallucination checks, and returns a structured JSON payload. **A real‑time SSE stream** provides live pipeline visibility.

**Tech Stack:**
- Node.js + Express (ES Modules)
- MongoDB (Mongoose) for session and citation caching
- External APIs: PubMed, OpenAlex, ClinicalTrials.gov
- LLMs: OpenRouter (primary) / Hugging Face (fallback)
- Vector Database: Supabase pgvector (optional, graceful fallback)
- Utilities: Axios, string‑similarity, Winston logger, SSE

---

## 🔗 Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/query` | Standard JSON RAG pipeline (one‑shot response) |
| POST | `/api/query/stream` | **SSE streaming** pipeline – live progress events |
| GET | `/health` | Health check |
| GET | `/api/test/huggingface` | Test HuggingFace chat completions |
| GET | `/api/test/openrouter` | Test OpenRouter connectivity |
| GET | `/api/test/huggingface-embedding` | Test HuggingFace embedding API |
| GET | `/api/test/all` | Test all LLM/embedding providers |

---

## 🎬 SSE Stream Event Sequence

The `/api/query/stream` endpoint emits the following events in order:

| Event | Data Payload |
|-------|--------------|
| `intent_extracted` | `{ disease, intent, confidence, searchString }` |
| `retrieval_started` | `{ sources: [...] }` |
| `source_completed` | `{ source, count }` (emitted up to 3×) |
| `deduplication_done` | `{ uniqueCount, rawCount }` |
| `ranking_done` | `{ topK }` |
| `reranking_done` | `{ count, semantic }` |
| `llm_started` | `{ model }` |
| `llm_completed` | `{ insightCount }` |
| `guardrails_done` | `{ insightCount }` |
| `complete` | `{ success, sessionId, data, meta }` |
| `error` | `{ error }` |

**Graceful fallback:** If the client does not send `Accept: text/event-stream`, the endpoint returns a standard JSON response identical to `POST /api/query`.

---

## 🧭 Request Flow – Step‑by‑Step

### 1. Entry Point: `server.js`
- Express configured with Helmet, CORS, JSON body parser, and rate limiter.
- Routes mounted: `/api/query`, `/api/query/stream`, and test endpoints.

### 2. Middleware: `validateInput.js`
- Ensures `query` is a non‑empty string; returns `400` if invalid.

### 3. Controller: `handleQuery` / `handleStreamQuery`
Both controllers share a common pipeline function `runPipeline` (in `streamController.js`). The difference is the output format: JSON vs. SSE.

#### 3.1 Session Loading / Creation
```javascript
let session = await Conversation.findOne({ sessionId });
if (!session) session = new Conversation({ sessionId });
```

#### 3.2 Intent Extraction (`extractMedicalIntent`)
**Location:** `services/normalization/extractor.js`

- **Rules‑First Fast Path:**
  - Substring match against `diseaseDictionary` (50+ diseases with synonyms).
  - Regex‑based intent detection (treatment, causes, prognosis, prevention, overview).
  - If disease found and confidence ≥ 0.7 → returns immediately, **no LLM call**.
- **LLM Extraction (only if needed):**
  - Calls OpenRouter with `meta-llama/llama-3.2-3b-instruct`.
  - Fallback: HuggingFace with `meta-llama/Llama-3.1-8B-Instruct:novita`.
  - Parses JSON response; normalises `"null"` strings to `null`.
- **Heuristic Fallback:** Uses regex intent + context keywords if all else fails.

**Returns:** `MedicalIntent` object containing `disease`, `intent`, `context`, `location`, `noise`, `searchString`, and `confidence`.

#### 3.3 Follow‑Up Detection
- `EXPAND_PATTERNS` (e.g., "tell me more") → reuses cached `lastResultIds`.
- New intent detected → keeps disease, triggers fresh retrieval.

#### 3.4 Validation
- If `disease` is null → returns `400` error: *"Please specify a medical condition."*

### 4. Retrieval Orchestration (`orchestrateRetrievalWithProgress`)
**Location:** `services/retrieval/orchestrator.js`

- Fires three fetchers in parallel using `Promise.allSettled` with per‑source progress callbacks:
  - `fetchFromPubMed(searchString, disease)`
  - `fetchFromOpenAlex(searchString)`
  - `fetchFromCTGov(disease, contextStr, location)`
- Each fetcher has a timeout (default 7s) enforced by Axios.

#### 4.1 PubMed Fetcher (`pubmed.js`)
- `esearch` → retrieves PMIDs for `"disease"[tiab] AND searchString`.
- If < 5 results, retries with just `disease`.
- `efetch` → fetches XML records.
- Normalisation: `normalizePubMedArticle` extracts title, abstract, authors, year, DOI.

#### 4.2 OpenAlex Fetcher (`openalex.js`)
- Calls `/works?search={searchString}&select=...` with field selection.
- Abstract reconstruction: `reconstructAbstract` from `abstract_inverted_index`.
- Normalisation: `normalizeOpenAlexWork`.

#### 4.3 ClinicalTrials.gov Fetcher (`ctgov.js`)
- Calls `/studies?query.cond={disease}&query.term={searchTerms}`.
- Optional location filtering.
- Normalisation: `normalizeCTGovStudy`.

#### 4.4 Merge & Deduplicate
- `deduplicateDocs` (DOI → title similarity). Returns `{ documents, sourceCounts, totalRaw }`.

### 5. Heuristic Ranking (`rankDocuments`)
**Location:** `services/ranking/heuristics.js`

**Scoring Formula:**
```
Score = (Recency × 0.4) + (Authority × 0.3) + (AbstractQuality × 0.2) + (KeywordBoost × 0.1)
```
- **Recency:** Current year = 1.0, last 2y = 0.8, last 5y = 0.5.
- **Authority:** PubMed = 0.9, OpenAlex = 0.7, ClinicalTrials = 0.6.
- **AbstractQuality:** Based on length.
- **KeywordBoost:** Matches intent terms in title/abstract.

Returns top `TOP_K_FOR_LLM` (default 15) documents.

### 6. Semantic Reranking (`semanticRerank`)
**Location:** `services/ranking/reranker.js` & `services/vector/supabase.js`

- If Supabase is configured:
  - Embeds user query via `embedText` (HuggingFace `all-MiniLM-L6-v2`).
  - Performs cosine similarity search against `documents` table.
  - Blends semantic scores with heuristic scores.
- If embedding fails or Supabase unavailable → **graceful fallback** to heuristic order.
- **Embedding endpoint:** `https://router.huggingface.co/hf-inference/models/sentence-transformers/all-MiniLM-L6-v2/pipeline/feature-extraction`

### 7. Persist Citations (`Citation` model)
- Upserts top documents into MongoDB for caching.

### 8. LLM Synthesis (`runLLMSynthesis`)
**Prompt:** `buildSynthesisPrompt` formats top 15 documents, disease, intent.

**LLM Call Chain:**
1. Primary: `callOpenRouter` with `meta-llama/llama-3.2-3b-instruct`.
2. Fallback: `callHuggingFace` with `meta-llama/Llama-3.1-8B-Instruct:novita`.
3. Ultimate fallback: `fallbackSynthesis` builds response directly from `rankedDocs`.

**HuggingFace Implementation:** Uses `fetch` directly to `https://router.huggingface.co/v1/chat/completions` (OpenAI‑compatible).

**Response Parsing:** `parseLLMOutput` extracts JSON from LLM string.

### 9. Anti‑Hallucination Guardrail (`applyGuardrails`)
**Location:** `utils/citationGuard.js`

- Compares each insight's `snippet` against the actual abstract using `string‑similarity`.
- Rejects insights with similarity < `SIMILARITY_THRESHOLD` (default **0.1** for demo).
- If all insights rejected, inserts a fallback insight from the top document.

### 10. Session Update
- Updates `Conversation` document with `diseaseContext`, `lastIntent`, `lastNormalizedQuery`, `lastResultIds` (top 10 sourceIds), and chat history (capped at 20).

### 11. Final Response
Returns `200 OK` with `sessionId`, `data` (guarded result), and `meta` (retrieval counts, timing, source breakdown).

---

## 📁 File Index & Key Functions (Updated)

| File | Purpose | Key Exports/Functions |
|------|---------|----------------------|
| `server.js` | Express app setup | – |
| `src/controllers/streamController.js` | **SSE streaming handler** | `handleStreamQuery`, `runPipeline` |
| `src/controllers/queryController.js` | JSON handler (uses `runPipeline`) | `handleQuery` |
| `src/controllers/testController.js` | Connectivity tests | `testHuggingFace`, `testOpenRouter`, `testHuggingFaceEmbedding`, `testAll` |
| `src/services/vector/supabase.js` | **Supabase vector operations** | `embedText`, `storeDocumentEmbedding`, `semanticSearch`, `isSupabaseAvailable` |
| `src/services/llm/huggingface.js` | HuggingFace client (router endpoint) | `callHuggingFace` |
| `src/services/llm/openrouter.js` | OpenRouter client | `callOpenRouter` |
| `src/services/ranking/reranker.js` | Semantic reranking orchestrator | `semanticRerank` |
| `src/utils/citationGuard.js` | Hallucination guard | `applyGuardrails` (threshold **0.1**) |
| `src/services/normalization/extractor.js` | Intent extraction | `extractMedicalIntent` (normalises `"null"` strings) |

---

## 🔄 Data Flow Diagram (SSE Mode)

```
User Query → POST /api/query/stream
    │
    ├─► SSE headers set, keepalive started
    │
    ├─► extractMedicalIntent → emit('intent_extracted')
    │
    ├─► orchestrateRetrievalWithProgress
    │       ├─► fetchFromPubMed ──► emit('source_completed')
    │       ├─► fetchFromOpenAlex ──► emit('source_completed')
    │       └─► fetchFromCTGov ──► emit('source_completed')
    │       └─► deduplicate ──► emit('deduplication_done')
    │
    ├─► rankDocuments ──► emit('ranking_done')
    │
    ├─► semanticRerank (Supabase) ──► emit('reranking_done')
    │
    ├─► runLLMSynthesis ──► emit('llm_started') → emit('llm_completed')
    │
    ├─► applyGuardrails ──► emit('guardrails_done')
    │
    ├─► update session in MongoDB
    │
    └─► emit('complete') with full payload → res.end()
```

---

## 🧪 Environment Variables (Updated)

| Variable | Description | Default |
|----------|-------------|---------|
| `MONGODB_URI` | MongoDB connection string | – |
| `HF_API_TOKEN` | Hugging Face API token | – |
| `OPENROUTER_API_KEY` | OpenRouter API key | – |
| `OPENROUTER_MODEL` | OpenRouter model | `meta-llama/llama-3.2-3b-instruct` |
| `HF_SYNTHESIS_MODEL` | HuggingFace model | `meta-llama/Llama-3.1-8B-Instruct:novita` |
| `HF_EMBEDDING_MODEL` | Embedding model | `sentence-transformers/all-MiniLM-L6-v2` |
| `NCBI_EMAIL` | PubMed E‑utilities | – |
| `NCBI_API_KEY` | Optional, increases rate limits | – |
| `OPENALEX_EMAIL` | OpenAlex polite pool | – |
| `SUPABASE_URL` | Supabase project URL | – |
| `SUPABASE_KEY` | Supabase anon/public key | – |
| `MAX_RESULTS_PER_SOURCE` | Documents per source | `50` |
| `TOP_K_FOR_LLM` | Documents for LLM context | `15` |
| `TOP_K_FINAL_OUTPUT` | Max insights returned | `8` |
| `RETRIEVAL_TIMEOUT_MS` | Per‑source API timeout | `7000` |
| `CITATION_GUARD_THRESHOLD` | Similarity threshold | `0.1` |

---
