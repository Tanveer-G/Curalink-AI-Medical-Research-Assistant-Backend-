import mongoose from 'mongoose';

/**
 * Citation — cached unified document schema.
 * Persisting retrieved articles avoids redundant API calls for
 * repeat queries and enables future vector-embedding workflows.
 */
const citationSchema = new mongoose.Schema(
  {
    sourceId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      // Format: "pubmed_12345" | "openalex_W12345" | "ctgov_NCT12345"
    },
    source: {
      type: String,
      enum: ['PubMed', 'OpenAlex', 'ClinicalTrials'],
      required: true,
    },
    title: { type: String, required: true },
    abstract: { type: String, default: '' },
    authors: { type: String, default: '' },
    year: { type: Number, default: null },
    url: { type: String, default: '' },
    doi: { type: String, default: null, index: true },
    rawScore: { type: Number, default: 0 },
    journal: { type: String, default: null },
    // Computed ranking score from heuristics.js
    rankScore: { type: Number, default: 0 },
    // Embedding vector placeholder (Phase 2)
    embedding: { type: [Number], default: undefined, select: false },
  },
  {
    timestamps: true,
  }
);

// TTL: evict cached citations after 7 days to stay fresh
citationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 604800 });

const Citation = mongoose.model('Citation', citationSchema);
export default Citation;
