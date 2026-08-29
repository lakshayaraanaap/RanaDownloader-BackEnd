const logger = require("../utils/logger");
const { formatError, AppError } = require("../utils/errorFormatter");
const env = require("../config/env");
const { redactUrl } = require("../utils/redact");

/**
 * Global error handler middleware.
 */
const errorHandler = (err, req, res, _next) => {
  let error = { ...err };
  error.message = err.message;
  // http-errors (body-parser etc.) keep statusCode/status on the function
  // prototype as non-enumerable props, so the spread above drops them.
  if (!error.statusCode && err.statusCode) error.statusCode = err.statusCode;
  if (!error.statusCode && err.status) error.statusCode = err.status;

  // Handle JSON parse errors from body-parser. Key off the robust `type`
  // marker (http-errors' entity.parse.failed) rather than brittle message
  // text — V8 changed the SyntaxError wording in newer Node versions.
  if (err.type === "entity.parse.failed" ||
      (err instanceof SyntaxError && err.statusCode === 400)) {
    error = new AppError("Invalid JSON payload", 400);
  }

  // PayloadTooLargeError and friends expose a type like "entity.too.large"
  if (err.type === "entity.too.large") {
    error = new AppError("Request body exceeds the maximum allowed size", 413);
  }

  if (env.NODE_ENV !== "test") {
    logger.error(err.message, {
      requestId: req.id,
      stack: err.stack,
      url: redactUrl(req.originalUrl),
      method: req.method,
      ip: req.ip,
    });
  }

  if (err.name === "CastError") {
    error = new AppError("Invalid ID format", 400);
  }

  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0];
    error = new AppError(`Duplicate value for field: ${field}`, 409);
  }

  if (err.name === "ValidationError") {
    const messages = Object.values(err.errors).map((e) => e.message);
    error = new AppError("Validation error", 400, messages);
  }

  if (err.name === "JsonWebTokenError") {
    error = new AppError("Invalid token", 401);
  }

  if (err.name === "TokenExpiredError") {
    error = new AppError("Token expired", 401);
  }

  const statusCode = error.statusCode || 500;
  const response = formatError(error);

  res.status(statusCode).json(response);
};

module.exports = errorHandler;
