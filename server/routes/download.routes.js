const express = require("express");
const router = express.Router();
const downloadController = require("../controllers/download.controller");
const { downloadLimiter } = require("../middleware/rateLimiter.middleware");
const validate = require("../middleware/validate.middleware");
const { validateQuery } = require("../middleware/validate.middleware");
const { validateDownloadBody, validateDownloadDirectQuery } = require("../validators/download.validator");
const { optionalAuthenticate } = require("../middleware/auth.middleware");
const { AppError } = require("../utils/errorFormatter");

router.post(
  "/",
  optionalAuthenticate,
  downloadLimiter,
  validate(validateDownloadBody),
  (req, res, next) => {
    // If user is authenticated, check they have required role
    if (req.user && !["user", "admin"].includes(req.user.role)) {
      return next(new AppError("Access denied. Insufficient permissions.", 403));
    }
    next();
  },
  downloadController.download
);
router.get(
  "/direct",
  optionalAuthenticate,
  downloadLimiter,
  validateQuery(validateDownloadDirectQuery),
  (req, res, next) => {
    // If user is authenticated, check they have required role
    if (req.user && !["user", "admin"].includes(req.user.role)) {
      return next(new AppError("Access denied. Insufficient permissions.", 403));
    }
    next();
  },
  downloadController.downloadDirect
);

module.exports = router;
