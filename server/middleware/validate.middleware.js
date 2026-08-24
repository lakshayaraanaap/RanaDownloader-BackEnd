const { AppError } = require("../utils/errorFormatter");

/**
 * Validate request body against an AJV-compiled schema.
 * @param {Function} validateFn - AJV validate function
 */
const validate = (validateFn) => {
  return (req, res, next) => {
    const valid = validateFn(req.body);
    if (!valid) {
      const errors = validateFn.errors.map(
        (e) => `${e.instancePath || ""} ${e.message}`
      );
      return next(new AppError("Validation failed", 400, errors));
    }
    next();
  };
};

/**
 * Validate request query parameters against an AJV-compiled schema.
 */
const validateQuery = (validateFn) => {
  return (req, res, next) => {
    const valid = validateFn(req.query);
    if (!valid) {
      const errors = validateFn.errors.map(
        (e) => `${e.instancePath || ""} ${e.message}`
      );
      return next(new AppError("Validation failed", 400, errors));
    }
    next();
  };
};

module.exports = validate;
module.exports.validateQuery = validateQuery;
