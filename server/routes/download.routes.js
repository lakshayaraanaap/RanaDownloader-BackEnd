const express = require("express");
const router = express.Router();
const downloadController = require("../controllers/download.controller");
const { downloadLimiter } = require("../middleware/rateLimiter.middleware");
const validate = require("../middleware/validate.middleware");
const { validateQuery } = require("../middleware/validate.middleware");
const { validateDownloadBody, validateDownloadDirectQuery } = require("../validators/download.validator");

router.post(
  "/",
  downloadLimiter,
  validate(validateDownloadBody),
  downloadController.download
);
router.get(
  "/direct",
  downloadLimiter,
  validateQuery(validateDownloadDirectQuery),
  downloadController.downloadDirect
);

module.exports = router;
