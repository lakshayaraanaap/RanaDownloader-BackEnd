const morgan = require("morgan");
const logger = require("../utils/logger");

// Custom token: per-request correlation id (set by app.js middleware).
morgan.token("id", (req) => req.id || "-");

/**
 * HTTP request logger middleware using morgan + winston.
 */
const requestLogger = morgan(
  ":id :method :url :status :res[content-length] - :response-time ms",
  {
    stream: {
      write: (message) => logger.info(message.trim()),
    },
    skip: (req) => req.url === "/health",
  }
);

module.exports = requestLogger;
