const rateLimit = require("express-rate-limit");
const env = require("../config/env");

/**
 * General rate limiter.
 */
const generalLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_MAX,
  message: {
    success: false,
    message: "Too many requests, please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Strict rate limiter for auth routes.
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: {
    success: false,
    message: "Too many authentication attempts, please try again after 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Limiter for /api/analyze — every request spawns a yt-dlp/Puppeteer job.
 */
const analyzeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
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
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: {
    success: false,
    message: "Too many download requests, please wait a moment and try again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = { generalLimiter, authLimiter, analyzeLimiter, downloadLimiter };
