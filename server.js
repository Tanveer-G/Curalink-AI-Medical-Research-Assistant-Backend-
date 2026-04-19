/**
 * server.js — Curalink Backend Entry Point
 *
 * Boots the Express server, connects to MongoDB, and mounts all routes.
 * All application logic lives in /src — this file is intentionally thin.
 *
 * Routes:
 *   GET  /health                  — Health check
 *   POST /api/query               — Standard JSON RAG pipeline
 *   POST /api/query/stream        — SSE streaming RAG pipeline ← NEW
 *   GET  /api/test/huggingface    — HuggingFace connectivity test
 *   GET  /api/test/openrouter     — OpenRouter connectivity test
 *   GET  /api/test/all            — All connectivity tests
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import env from './src/config/env.js';
import { connectDB } from './src/config/db.js';
import logger from './src/utils/logger.js';
import { validateQueryRequest } from './src/middleware/validateInput.js';
import { globalErrorHandler } from './src/middleware/errorHandler.js';
import { handleQuery } from './src/controllers/queryController.js';
import { handleStreamQuery } from './src/controllers/streamController.js';
import { testHuggingFace, testOpenRouter, testAll, testHuggingFaceEmbedding } from './src/controllers/testController.js';

const app = express();

// ─── Security & Parsing ────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({ origin: '*' })); // Tighten for production
app.use(express.json({ limit: '1mb' }));

// ─── Rate Limiting ─────────────────────────────────────────────────────────
const limiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  max:      env.rateLimitMax,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { success: false, error: 'Too many requests — please slow down.' },
});
app.use('/api/', limiter);

// ─── Health Check ──────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({
    status:    'ok',
    service:   'curalink-backend',
    timestamp: new Date().toISOString(),
    version:   '1.1.0',
  });
});

// ─── API Routes ────────────────────────────────────────────────────────────
// NOTE: /stream must be registered BEFORE /api/query to avoid route shadowing
app.post('/api/query/stream', validateQueryRequest, handleStreamQuery);
app.post('/api/query',        validateQueryRequest, handleQuery);

app.get('/api/test/huggingface', testHuggingFace);
app.get('/api/test/openrouter',  testOpenRouter);
app.get('/api/test/all',         testAll);
app.get('/api/test/huggingface-embedding', testHuggingFaceEmbedding);
// ─── 404 ───────────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ success: false, error: 'Route not found.' });
});

// ─── Global Error Handler ──────────────────────────────────────────────────
app.use(globalErrorHandler);

// ─── Bootstrap ─────────────────────────────────────────────────────────────
async function bootstrap() {
  await connectDB();

  app.listen(env.port, () => {
    logger.info(`🚀 Curalink backend running on port ${env.port} [${env.nodeEnv}]`);
    logger.info(`   Health:        GET  http://localhost:${env.port}/health`);
    logger.info(`   Query (JSON):  POST http://localhost:${env.port}/api/query`);
    logger.info(`   Query (SSE):   POST http://localhost:${env.port}/api/query/stream`);
  });
}

bootstrap().catch((err) => {
  logger.error(`[Bootstrap] Fatal: ${err.message}`);
  process.exit(1);
});

process.on('SIGTERM', () => {
  logger.info('[Process] SIGTERM — shutting down gracefully');
  process.exit(0);
});
