const rateLimit = require("express-rate-limit");
const env = require("../config/env");

/**
 * General rate limiter.
 */
const generalLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_MAX,
  // Load-balancer probes poll these every few seconds from a small set of
  // internal IPs; counting them against the shared budget would exhaust it
  // and make the platform flag the instance unhealthy.
  skip: (req) => req.path === "/health" || req.path === "/ready",
  message: {
    success: false,
    message: "Too many requests, please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Strict rate limiter for auth routes.
 * The max is env-overridable so test suites (and self-hosted deployments
 * behind proxies that share one IP) can raise it without code changes.
 */
const authLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: Number.parseInt(env.AUTH_RATE_LIMIT_MAX, 10) || 15,
  // Compute the human-readable window from the configured value so the message
  // stays correct when RATE_LIMIT_WINDOW_MS is changed.
  message: {
    success: false,
    message: `Too many authentication attempts, please try again after ${Math.max(
      1,
      Math.round(env.RATE_LIMIT_WINDOW_MS / 60000)
    )} minutes.`,
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Limiter for /api/analyze — every request spawns a yt-dlp/Puppeteer job.
 */
const analyzeLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: Number.parseInt(env.ANALYZE_RATE_LIMIT_MAX, 10) || 40,
  message: {
    success: false,
    message: "Too many analysis requests, please wait a moment and try again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Limiter for download endpoints — each request can stream large files or
 * run ffmpeg merges server-side.
 */
const downloadLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: Number.parseInt(env.DOWNLOAD_RATE_LIMIT_MAX, 10) || 30,
  message: {
    success: false,
    message: "Too many download requests, please wait a moment and try again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Limiter for the public contact form — blocks mail/DB flooding.
 * The max is env-overridable for test suites.
 */
const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number.parseInt(env.CONTACT_RATE_LIMIT_MAX, 10) || 5,
  message: {
    success: false,
    message: "Too many messages sent. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = {
  generalLimiter,
  authLimiter,
  analyzeLimiter,
  downloadLimiter,
  contactLimiter,
};
