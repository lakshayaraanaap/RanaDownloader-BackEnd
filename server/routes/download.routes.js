const express = require("express");
const router = express.Router();
const downloadController = require("../controllers/download.controller");
const { downloadLimiter } = require("../middleware/rateLimiter.middleware");

router.post("/", downloadLimiter, downloadController.download);
router.get("/direct", downloadLimiter, downloadController.downloadDirect);

module.exports = router;
