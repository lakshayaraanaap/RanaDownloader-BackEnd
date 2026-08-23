const logger = require("../utils/logger");
const { formatError } = require("../utils/errorFormatter");
const env = require("../config/env");

/**
 * Global error handler middleware.
 */
const errorHandler = (err, req, res, _next) => {
  let error = { ...err };
  error.message = err.message;

  if (env.NODE_ENV !== "test") {
    logger.error(err.message, {
      requestId: req.id,
      stack: err.stack,
      url: req.originalUrl,
      method: req.method,
      ip: req.ip,
    });
  }

  if (err.name === "CastError") {
    error = { statusCode: 400, message: "Invalid ID format" };
  }

  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0];
    error = {
      statusCode: 409,
      message: `Duplicate value for field: ${field}`,
    };
  }

  if (err.name === "ValidationError") {
    const messages = Object.values(err.errors).map((e) => e.message);
    error = { statusCode: 400, message: "Validation error", errors: messages };
  }

  if (err.name === "JsonWebTokenError") {
    error = { statusCode: 401, message: "Invalid token" };
  }

  if (err.name === "TokenExpiredError") {
    error = { statusCode: 401, message: "Token expired" };
  }

  const statusCode = error.statusCode || 500;
  const response = formatError(error);

  res.status(statusCode).json(response);
};

module.exports = errorHandler;
