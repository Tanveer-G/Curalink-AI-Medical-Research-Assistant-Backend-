import mongoose from 'mongoose';
import env from './env.js';
import logger from '../utils/logger.js';

const RETRY_INTERVAL_MS = 5000;
const MAX_RETRIES = 5;

/**
 * Establishes a MongoDB connection with exponential back-off.
 * Reuses the existing connection if already connected.
 */
export async function connectDB() {
  if (mongoose.connection.readyState === 1) return; // already connected

  mongoose.set('strictQuery', true);

  let attempt = 0;

  while (attempt < MAX_RETRIES) {
    try {
      await mongoose.connect(env.mongoUri, {
        serverSelectionTimeoutMS: 5000,
        socketTimeoutMS: 45000,
      });
      logger.info('[DB] MongoDB connected successfully');
      return;
    } catch (err) {
      attempt++;
      logger.error(
        `[DB] Connection attempt ${attempt}/${MAX_RETRIES} failed: ${err.message}`
      );
      if (attempt >= MAX_RETRIES) {
        logger.error('[DB] Max retries reached. Exiting.');
        process.exit(1);
      }
      await new Promise((r) => setTimeout(r, RETRY_INTERVAL_MS * attempt));
    }
  }
}

// Surface disconnect events to the logger
mongoose.connection.on('disconnected', () =>
  logger.warn('[DB] MongoDB disconnected')
);
mongoose.connection.on('reconnected', () =>
  logger.info('[DB] MongoDB reconnected')
);
