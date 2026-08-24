const express = require("express");
const router = express.Router();
const userController = require("../controllers/user.controller");
const authController = require("../controllers/auth.controller");
const { authenticate } = require("../middleware/auth.middleware");
const validate = require("../middleware/validate.middleware");
const authValidator = require("../validators/auth.validator");
const userValidator = require("../validators/user.validator");

router.get("/profile", authenticate, userController.getProfile);

router.put(
  "/profile",
  authenticate,
  validate(userValidator.validateUpdateProfile),
  userController.updateProfile
);

router.delete("/profile", authenticate, userController.deleteProfile);

router.put(
  "/change-password",
  authenticate,
  validate(authValidator.changePassword),
  authController.changePassword
);

module.exports = router;
