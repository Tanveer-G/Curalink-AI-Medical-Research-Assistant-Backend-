/**
 * validateInput.js — Request Validation Middleware
 *
 * Validates the POST /api/query request body before it reaches
 * the controller. Fails fast with clear error messages.
 */

/**
 * Validates that `query` is a non-empty string within sane length bounds.
 */
export function validateQueryRequest(req, res, next) {
  const { query, sessionId } = req.body ?? {};

  if (!query || typeof query !== 'string') {
    return res.status(400).json({
      success: false,
      error: '`query` field is required and must be a non-empty string.',
    });
  }

  const trimmed = query.trim();

  if (trimmed.length < 3) {
    return res.status(400).json({
      success: false,
      error: '`query` is too short. Please describe what you\'d like to know.',
    });
  }

  if (trimmed.length > 1000) {
    return res.status(400).json({
      success: false,
      error: '`query` exceeds the 1000-character limit. Please be more concise.',
    });
  }

  // Sanitise: strip null bytes and control characters
  req.body.query = trimmed.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // sessionId is optional but must be a string if provided
  if (sessionId !== undefined && typeof sessionId !== 'string') {
    return res.status(400).json({
      success: false,
      error: '`sessionId` must be a string if provided.',
    });
  }

  next();
}
