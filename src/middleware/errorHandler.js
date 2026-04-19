/**
 * errorHandler.js — Global Express Error Handler
 *
 * Catches all errors propagated via next(err) and maps them to
 * structured JSON responses. Must be registered LAST in the Express
 * middleware chain.
 */

import logger from '../utils/logger.js';

/**
 * Maps known error types to appropriate HTTP status codes.
 * @param {Error} err
 * @returns {number}
 */
function resolveStatusCode(err) {
  // Axios HTTP errors (upstream API failures)
  if (err.isAxiosError) {
    const upstreamStatus = err.response?.status;
    if (upstreamStatus === 429) return 429; // Rate limited by upstream
    if (upstreamStatus === 503) return 503; // Upstream unavailable
    return 502; // Generic bad gateway
  }
  // Mongoose validation errors
  if (err.name === 'ValidationError') return 400;
  // Mongoose duplicate key
  if (err.code === 11000) return 409;
  // JSON parse errors
  if (err instanceof SyntaxError && err.status === 400) return 400;

  return err.statusCode ?? err.status ?? 500;
}

/**
 * Human-readable message for common upstream failures.
 * @param {Error} err
 * @returns {string}
 */
function resolveUserMessage(err) {
  if (err.isAxiosError) {
    const status = err.response?.status;
    if (status === 429) return 'An upstream API is rate-limited. Please wait a moment and try again.';
    if (status === 503) return 'An upstream research service is temporarily unavailable.';
    return 'Failed to fetch data from an external research service. Please try again.';
  }
  if (err.name === 'ValidationError') return err.message;
  return 'An unexpected error occurred. Please try again.';
}

// eslint-disable-next-line no-unused-vars
export function globalErrorHandler(err, req, res, next) {
  const statusCode = resolveStatusCode(err);
  const userMessage = resolveUserMessage(err);

  // Log the full error details server-side
  logger.error(
    `[ErrorHandler] ${statusCode} — ${err.message}` +
      (err.stack && statusCode === 500 ? `\n${err.stack}` : '')
  );

  // Never expose stack traces or internal messages to clients in production
  res.status(statusCode).json({
    success: false,
    error: userMessage,
    ...(process.env.NODE_ENV === 'development' && {
      _debug: { message: err.message, stack: err.stack },
    }),
  });
}
