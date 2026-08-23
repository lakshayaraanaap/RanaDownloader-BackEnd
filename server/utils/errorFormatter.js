/**
 * Custom API Error class.
 */
class AppError extends Error {
  constructor(message, statusCode = 500, errors = null) {
    super(message);
    this.statusCode = statusCode;
    this.errors = errors;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Format error for consistent API response.
 */
const formatError = (error) => {
  if (error.isOperational) {
    return {
      success: false,
      message: error.message,
      ...(error.errors && { errors: error.errors }),
    };
  }

  return {
    success: false,
    message: "Internal server error",
  };
};

module.exports = { AppError, formatError };
