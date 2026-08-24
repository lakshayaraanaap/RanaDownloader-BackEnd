const morgan = require("morgan");
const logger = require("../utils/logger");
const { redactUrl } = require("../utils/redact");

// Custom token: per-request correlation id (set by app.js middleware).
morgan.token("id", (req) => req.id || "-");

// Signed/auth query parameters must never reach the logs.
morgan.token("safe-url", (req) => redactUrl(req.originalUrl || req.url));

/**
 * HTTP request logger middleware using morgan + winston.
 */
const requestLogger = morgan(
  ":id :method :safe-url :status :res[content-length] - :response-time ms",
  {
    stream: {
      write: (message) => logger.info(message.trim()),
    },
    skip: (req) => req.url === "/health",
  }
);

module.exports = requestLogger;
