const express = require("express");
const router = express.Router();
const authController = require("../controllers/auth.controller");
const { authenticate } = require("../middleware/auth.middleware");
const validate = require("../middleware/validate.middleware");
const authValidator = require("../validators/auth.validator");
const { authLimiter } = require("../middleware/rateLimiter.middleware");

router.post(
  "/register",
  authLimiter,
  validate(authValidator.register),
  authController.register
);

router.post(
  "/login",
  authLimiter,
  validate(authValidator.login),
  authController.login
);

router.post("/logout", authenticate, authController.logout);

router.post(
  "/logout-all",
  authLimiter,
  authenticate,
  authController.logoutAll
);

router.post(
  "/refresh",
  authLimiter,
  validate(authValidator.refresh),
  authController.refresh
);

router.post(
  "/forgot-password",
  authLimiter,
  validate(authValidator.forgotPassword),
  authController.forgotPassword
);

router.post(
  "/reset-password",
  authLimiter,
  validate(authValidator.resetPassword),
  authController.resetPassword
);

module.exports = router;
