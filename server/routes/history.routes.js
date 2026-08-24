const express = require("express");
const router = express.Router();
const historyController = require("../controllers/history.controller");
const { authenticate } = require("../middleware/auth.middleware");

router.get("/", authenticate, historyController.getHistory);

router.delete("/:id", authenticate, historyController.deleteHistory);

module.exports = router;
