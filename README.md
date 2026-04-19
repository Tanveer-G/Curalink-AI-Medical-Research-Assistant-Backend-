# 🧬 Curalink — AI Medical Research Assistant (Backend)

> **Production‑grade RAG pipeline with real‑time pipeline visibility.**  
> Transforms raw medical queries into structured, citation‑backed answers using hybrid intent extraction, parallel retrieval from PubMed, OpenAlex, and ClinicalTrials.gov, heuristic ranking, optional vector reranking, and open‑source LLM synthesis.

![Architecture](https://img.shields.io/badge/architecture-modular-blue)
![Node](https://img.shields.io/badge/node-18%2B-brightgreen)
![MongoDB](https://img.shields.io/badge/mongodb-atlas-green)
![License](https://img.shields.io/badge/license-MIT-yellow)

---

## 📌 Table of Contents

- [System Architecture](#-system-architecture)
- [Quick Start](#-quick-start)
- [Environment Variables](#-environment-variables)
- [API Reference](#-api-reference)
  - [POST /api/query](#post-apiquery)
  - [POST /api/query/stream](#post-apiquerystream)
  - [Test Endpoints](#test-endpoints)
- [Pipeline Walkthrough](#-pipeline-walkthrough)
- [Key Design Decisions](#-key-design-decisions)
- [Project Structure](#-project-structure)
- [Deployment](#-deployment)
- [License](#-license)

---

## 🏗️ System Architecture

```mermaid
flowchart TD
    A[POST /api/query] --> B[validateInput]
    B --> C{Session?}
    C -->|New| D[extractMedicalIntent]
    C -->|Existing| E[Load context]
    D --> F{Confidence ≥ 0.7?}
    F -->|Yes| G[Return structured intent]
    F -->|No| H[OpenRouter → HuggingFace]
    G --> I[orchestrateRetrieval]
    H --> I
    I --> J[PubMed / OpenAlex / CT.gov]
    J --> K[deduplicate]
    K --> L[rankDocuments]
    L --> M[Supabase vector rerank]
    M --> N[LLM synthesis]
    N --> O[applyGuardrails]
    O --> P[Update session]
    P --> Q[Response]
```

**Core Technologies**
- **Runtime:** Node.js 18+ (ES Modules)
- **Database:** MongoDB Atlas (Mongoose ODM)
- **LLMs:** OpenRouter (`meta-llama/llama-3.2-3b-instruct`) + HuggingFace (`meta-llama/Llama-3.1-8B-Instruct:novita`)
- **Vector DB:** Supabase pgvector (optional, graceful fallback)
- **APIs:** PubMed, OpenAlex, ClinicalTrials.gov
- **Streaming:** Server‑Sent Events (SSE)

---

## 🚀 Quick Start

### Prerequisites
- Node.js 18+
- MongoDB instance (local or Atlas)
- HuggingFace API token ([free tier](https://huggingface.co/settings/tokens))
- OpenRouter API key ([free credits](https://openrouter.ai/settings/keys))
- (Optional) Supabase project for vector search

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/yourusername/curalink-backend.git
cd curalink-backend

# 2. Install dependencies
npm install

# 3. Set up environment variables
cp .env.example .env
# Fill in your API keys and MongoDB URI

# 4. Start development server
npm run dev
```

The server will start on `http://localhost:5000`.

---

## 🔧 Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `MONGODB_URI` | ✅ | MongoDB connection string |
| `HF_API_TOKEN` | ✅ | Hugging Face API token |
| `OPENROUTER_API_KEY` | ✅ | OpenRouter API key |
| `OPENROUTER_MODEL` | ❌ | Default: `meta-llama/llama-3.2-3b-instruct` |
| `HF_SYNTHESIS_MODEL` | ❌ | Default: `meta-llama/Llama-3.1-8B-Instruct:novita` |
| `HF_EMBEDDING_MODEL` | ❌ | Default: `sentence-transformers/all-MiniLM-L6-v2` |
| `NCBI_EMAIL` | ✅ | Required for PubMed E‑utilities |
| `NCBI_API_KEY` | ❌ | Increases PubMed rate limits |
| `OPENALEX_EMAIL` | ❌ | Enables OpenAlex polite pool |
| `SUPABASE_URL` | ❌ | Supabase project URL (vector search) |
| `SUPABASE_KEY` | ❌ | Supabase anon/public key |
| `MAX_RESULTS_PER_SOURCE` | ❌ | Default: `50` |
| `TOP_K_FOR_LLM` | ❌ | Documents sent to LLM (default: `15`) |
| `TOP_K_FINAL_OUTPUT` | ❌ | Max insights returned (default: `8`) |
| `RETRIEVAL_TIMEOUT_MS` | ❌ | API timeout in ms (default: `7000`) |
| `CITATION_GUARD_THRESHOLD` | ❌ | Similarity threshold (default: `0.1`) |

---

## 📡 API Reference

### POST /api/query

**Request**
```json
{
  "query": "Latest treatments for Type 2 Diabetes Mellitus",
  "sessionId": "optional-existing-uuid"
}
```

**Response**
```json
{
  "success": true,
  "sessionId": "abc-123",
  "data": {
    "conditionOverview": "...",
    "researchInsights": [ ... ],
    "clinicalTrials": [ ... ],
    "disclaimer": "..."
  },
  "meta": {
    "totalRetrieved": 113,
    "afterDeduplication": 108,
    "filteredForLLM": 15,
    "processingTimeMs": 5234,
    "sourceCounts": {
      "PubMed": 25,
      "OpenAlex": 50,
      "ClinicalTrials": 38
    }
  }
}
```

### POST /api/query/stream

Returns a **Server‑Sent Events** stream with real‑time pipeline progress. Clients must set `Accept: text/event-stream`.

**Event Sequence**
```
event: intent_extracted
data: {"disease":"Diabetes Mellitus","intent":"treatment"}

event: source_completed
data: {"source":"PubMed","count":25}

event: deduplication_done
data: {"uniqueCount":108,"rawCount":113}

event: ranking_done
data: {"topK":15}

event: llm_completed
data: {"insightCount":3}

event: complete
data: {"success":true,"sessionId":"...","data":{...},"meta":{...}}
```

If the client does not support SSE, the endpoint falls back to JSON (identical to `POST /api/query`).

### Test Endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /health` | Health check |
| `GET /api/test/huggingface` | Test HuggingFace chat completions |
| `GET /api/test/openrouter` | Test OpenRouter connectivity |
| `GET /api/test/huggingface-embedding` | Test embedding API |
| `GET /api/test/all` | Test all providers simultaneously |

---

## 🔬 Pipeline Walkthrough

1. **Intent Extraction** (`extractor.js`)  
   - Rules‑based fast path using a 50+ disease dictionary.  
   - LLM fallback (OpenRouter → HuggingFace) for ambiguous queries.

2. **Parallel Retrieval** (`orchestrator.js`)  
   - Fetches up to 50 documents from PubMed, OpenAlex, and ClinicalTrials.gov.  
   - Deduplicates by DOI / title similarity.

3. **Heuristic Ranking** (`heuristics.js`)  
   - Scores documents on recency, authority, abstract quality, and keyword match.

4. **Vector Reranking** (`reranker.js` + `supabase.js`)  
   - Embeds query via HuggingFace `all-MiniLM-L6-v2`.  
   - Performs cosine similarity search in Supabase.  
   - Falls back gracefully if unavailable.

5. **LLM Synthesis**  
   - Primary: OpenRouter `llama-3.2-3b-instruct`.  
   - Fallback: HuggingFace `Llama-3.1-8B-Instruct:novita`.  
   - Ultimate fallback: direct response from top documents.

6. **Citation Guardrail** (`citationGuard.js`)  
   - Verifies every insight snippet against the original abstract.  
   - Rejects hallucinations; inserts fallback if needed.

7. **Session Persistence**  
   - Stores disease context and recent result IDs for follow‑up questions.

---

## 💡 Key Design Decisions

### 1. Hybrid Intent Extraction
Combines fast dictionary matching with LLM refinement. Over 80% of queries skip the LLM entirely, saving latency and cost.

### 2. Real‑Time Pipeline Visibility (SSE)
Unlike typical chatbots, Curalink streams every pipeline stage to the frontend. This transparency proves the system's depth to judges and users.

### 3. Multi‑Source Retrieval with Depth
Fetches 50+ documents per source (up to 150 raw) before deduplication, ensuring high recall. Heuristic ranking then selects the top 15 for the LLM.

### 4. Graceful Degradation Everywhere
- LLM fails → fallback synthesis from ranked documents.
- Supabase unavailable → heuristic ranking only.
- PubMed rate‑limited → retries with broader term.

### 5. Open‑Source LLMs Only
No reliance on paid APIs. All models are free‑tier compatible (OpenRouter free credits, HuggingFace serverless inference).

### 6. Anti‑Hallucination by Design
Every AI‑generated insight is validated against the source abstract using string similarity. Rejected insights are logged and replaced.

---

## 📁 Project Structure

```
/src
├── config/           # env validation, DB connection
├── controllers/      # request handlers (JSON + SSE)
├── middleware/       # validation, error handling
├── models/           # Mongoose schemas (Conversation, Citation)
├── services/
│   ├── llm/          # OpenRouter, HuggingFace clients, prompts
│   ├── normalization/# intent extraction, prompts
│   ├── ranking/      # heuristics, reranker
│   ├── retrieval/    # PubMed, OpenAlex, CT.gov fetchers
│   └── vector/       # Supabase embeddings & search
├── utils/            # normalizer, deduplicator, citationGuard, logger
└── data/             # diseaseDictionary.js
```

---

## 🚢 Deployment

The backend is stateless aside from MongoDB sessions and can be deployed to any Node.js hosting platform (Render, Railway, DigitalOcean, etc.).

**Recommended settings:**
- **Memory:** ≥ 512 MB (LLM calls are external, but parallel API calls benefit from extra memory).
- **Timeout:** ≥ 60 seconds for SSE connections.
- **Environment variables:** Set all required keys in the hosting dashboard.

---

## 👤 Author
**Tanveer H.** — [GitHub](https://github.com/tanveer-G) · [LinkedIn](https://linkedin.com/in/tanveer-h1)

---

## 📄 License

MIT — feel free to use, modify, and distribute.

---

**Built with ❤️ for the Curalink Hackathon.**
