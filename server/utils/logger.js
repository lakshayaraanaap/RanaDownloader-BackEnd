const winston = require("winston");
const path = require("path");
const env = require("../config/env");
const { redactMessage } = require("./redact");

// Winston v3 spreads extra object args onto `info` directly (e.g.
// logger.error(msg, { url }) -> info.url), so scrub both the message and any
// top-level string property (except structural keys).
const NON_LOG_KEYS = new Set(["level", "message", "timestamp", "service", "stack", "splat"]);

const redactFormat = winston.format((info) => {
  info.message = redactMessage(String(info.message));
  for (const [key, value] of Object.entries(info)) {
    if (NON_LOG_KEYS.has(key)) continue;
    if (typeof value === "string") {
      info[key] = redactMessage(value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      // Nested meta objects (e.g. info.meta = {...})
      for (const [k2, v2] of Object.entries(value)) {
        if (typeof v2 === "string" && k2 !== "stack") {
          value[k2] = redactMessage(v2);
        }
      }
    }
  }
  return info;
});

const logDir = path.join(__dirname, "..", "logs");

const logger = winston.createLogger({
  level: env.LOG_LEVEL,
  format: winston.format.combine(
    winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
    winston.format.errors({ stack: true }),
    redactFormat(),
    winston.format.json()
  ),
  defaultMeta: { service: "ranadownloader" },
  transports: [
    new winston.transports.File({
      filename: path.join(logDir, "error.log"),
      level: "error",
      maxsize: 5242880,
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: path.join(logDir, "combined.log"),
      maxsize: 5242880,
      maxFiles: 5,
    }),
  ],
});

if (env.NODE_ENV !== "production") {
  logger.add(
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    })
  );
}

module.exports = logger;
