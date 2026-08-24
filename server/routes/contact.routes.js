const express = require("express");
const router = express.Router();
const contactController = require("../controllers/contact.controller");
const validate = require("../middleware/validate.middleware");
const contactValidator = require("../validators/contact.validator");
const { contactLimiter } = require("../middleware/rateLimiter.middleware");

router.post(
  "/",
  contactLimiter,
  validate(contactValidator.contact),
  contactController.createContact
);

module.exports = router;
