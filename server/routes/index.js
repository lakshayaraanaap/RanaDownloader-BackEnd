const express = require("express");
const router = express.Router();
const mediaController = require("../controllers/media.controller");
const validate = require("../middleware/validate.middleware");
const mediaValidator = require("../validators/media.validator");
const { analyzeLimiter } = require("../middleware/rateLimiter.middleware");
const { optionalAuthenticate } = require("../middleware/auth.middleware");

const authRoutes = require("./auth.routes");
const userRoutes = require("./user.routes");
const downloadRoutes = require("./download.routes");
const historyRoutes = require("./history.routes");
const contactRoutes = require("./contact.routes");

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/download", downloadRoutes);

router.post(
  "/analyze",
  analyzeLimiter,
  optionalAuthenticate,
  validate(mediaValidator.analyze),
  mediaController.analyze
);

router.use("/history", historyRoutes);
router.use("/contact", contactRoutes);

module.exports = router;
