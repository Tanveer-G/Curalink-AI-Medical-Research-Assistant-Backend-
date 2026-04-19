import mongoose from 'mongoose';

const historyEntrySchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ['user', 'assistant'],
      required: true,
    },
    content: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const locationSchema = new mongoose.Schema(
  {
    country: { type: String, default: null },
    city: { type: String, default: null },
  },
  { _id: false }
);

/**
 * Conversation — stores session context so follow-up queries
 * like "What about side effects?" retain disease & intent awareness.
 */
const conversationSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      unique: true,
      required: true,
      index: true,
    },
    diseaseContext: {
      type: String,
      default: null,
      // e.g. "Lung Cancer"
    },
    lastIntent: {
      type: String,
      enum: ['treatment', 'causes', 'prognosis', 'prevention', 'overview', null],
      default: null,
    },
    lastNormalizedQuery: {
      type: String,
      default: null,
    },
    // Top sourceIds from previous search — used for "Tell me more" follow-ups
    lastResultIds: {
      type: [String],
      default: [],
    },
    location: {
      type: locationSchema,
      default: () => ({ country: null, city: null }),
    },
    history: {
      type: [historyEntrySchema],
      default: [],
    },
  },
  {
    timestamps: true, // createdAt / updatedAt
  }
);

// Automatically remove sessions older than 24 hours (TTL index)
conversationSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 86400 });

const Conversation = mongoose.model('Conversation', conversationSchema);
export default Conversation;
