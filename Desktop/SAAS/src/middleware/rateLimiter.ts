import rateLimit from 'express-rate-limit';
import { AuthenticatedRequest } from '../controllers/examController';

/**
 * Snapshot Route Rate Limiter
 *
 * MEDIUM-1 FIX: The POST /snapshots endpoint is designed for high-frequency
 * autosave calls (every keystroke/answer change). Without rate limiting, a
 * single malicious authenticated client can flood Redis with unbounded writes,
 * exhausting memory and degrading service for all users.
 *
 * Configuration:
 * - Window: 1 minute (60,000ms)
 * - Max requests: 120 per window per user
 * - Key: Authenticated user ID (falls back to IP if somehow missing)
 * - Headers: Standard RateLimit-* headers included for client awareness
 * - Fail behavior: Returns 429 with Retry-After header
 */
export const snapshotRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute window
  max: 120, // 120 requests per minute per user — generous for autosave, lethal for abuse
  standardHeaders: true, // Return RateLimit-* headers (RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset)
  legacyHeaders: false, // Disable X-RateLimit-* headers (deprecated)

  // Key by authenticated user ID to prevent per-user abuse.
  // Falls back to IP if user is somehow not set (shouldn't happen behind authMiddleware).
  keyGenerator: (req) => {
    const authReq = req as AuthenticatedRequest;
    return authReq.user?.id || req.ip || 'unknown';
  },

  // Custom response matching our API error format
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too Many Requests: Snapshot rate limit exceeded. Max 120 per minute.',
    });
  },

  // Skip rate limiting for failed requests (4xx/5xx) — only count successful writes
  skipFailedRequests: true,
});
