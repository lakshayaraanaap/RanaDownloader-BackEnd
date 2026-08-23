const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const mediaController = require("../controllers/media.controller");
const validate = require("../middleware/validate.middleware");
const authenticate = require("../middleware/auth.middleware");
const mediaValidator = require("../validators/media.validator");
const { analyzeLimiter } = require("../middleware/rateLimiter.middleware");

const execFileAsync = promisify(execFile);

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
  validate(mediaValidator.analyze),
  mediaController.analyze
);

// Cookie management for logged-in users only. Cookies.txt holds live session
// credentials (Facebook/Instagram) and drives server-side scraping, so these
// endpoints must never be public.
router.get("/cookies/status", authenticate, (req, res) => {
  const cookiesFile = path.join(__dirname, "..", "cookies.txt");
  const exists = fs.existsSync(cookiesFile);
  let domains = [];
  if (exists) {
    try {
      const content = fs.readFileSync(cookiesFile, "utf-8");
      const lines = content.split("\n").filter((l) => l && !l.startsWith("#"));
      const domainSet = new Set();
      for (const line of lines) {
        const parts = line.split("\t");
        if (parts.length >= 1) {
          const domain = parts[0].replace(/^\./, "");
          if (domain) domainSet.add(domain);
        }
      }
      domains = [...domainSet];
    } catch {}
  }
  res.json({
    success: true,
    data: {
      hasCookies: exists,
      domains,
      hasFacebook: domains.some((d) => d.includes("facebook.com")),
      hasInstagram: domains.some((d) => d.includes("instagram.com")),
    },
  });
});

router.post("/cookies", authenticate, express.text({ type: "text/plain", limit: "5mb" }), (req, res) => {
  try {
    const cookiesFile = path.join(__dirname, "..", "cookies.txt");
    const content = req.body;
    if (!content || !content.includes("# Netscape HTTP Cookie File")) {
      return res.status(400).json({
        success: false,
        message: "Invalid cookies file. Must be Netscape format (export from browser extension).",
      });
    }

    const newLines = content.split("\n").filter((l) => l && !l.startsWith("#"));
    const newDomains = new Set();
    for (const line of newLines) {
      const parts = line.split("\t");
      if (parts.length >= 1) newDomains.add(parts[0]);
    }

    let mergedContent = content;

    if (fs.existsSync(cookiesFile)) {
      const existing = fs.readFileSync(cookiesFile, "utf-8");
      const existingLines = existing.split("\n").filter((l) => l && !l.startsWith("#"));
      const kept = [];
      for (const line of existingLines) {
        const parts = line.split("\t");
        if (parts.length >= 1 && !newDomains.has(parts[0])) {
          kept.push(line);
        }
      }
      if (kept.length > 0) {
        mergedContent = content.trimEnd() + "\n" + kept.join("\n") + "\n";
      }
    }

    fs.writeFileSync(cookiesFile, mergedContent, "utf8");

    const domainList = [...newDomains].map((d) => d.replace(/^\./, "")).filter(Boolean);
    res.json({
      success: true,
      message: `Cookies saved for: ${domainList.join(", ") || "unknown domains"}. These will be used for all downloads.`,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: "Failed to save cookies" });
  }
});

router.delete("/cookies", authenticate, (req, res) => {
  const cookiesFile = path.join(__dirname, "..", "cookies.txt");
  if (fs.existsSync(cookiesFile)) {
    fs.unlinkSync(cookiesFile);
  }
  res.json({ success: true, message: "Cookies deleted." });
});

// Try to extract cookies from Chrome automatically (requires admin)
router.post("/cookies/extract", authenticate, async (req, res) => {
  // Script lives at the repo root (same place the exec cwd points to)
  const helperScript = path.join(__dirname, "..", "..", "..", "extract_cookies.py");
  const cookiesFile = path.join(__dirname, "..", "cookies.txt");

  if (!fs.existsSync(helperScript)) {
    return res.status(404).json({
      success: false,
      message: "Cookie extraction script not found. Please export cookies manually using the 'Get cookies.txt LOCALLY' Chrome extension.",
    });
  }

  try {
    const { stdout, stderr } = await execFileAsync("python", [helperScript], {
      timeout: 30000,
      cwd: path.join(__dirname, "..", "..", ".."),
    });

    if (fs.existsSync(cookiesFile)) {
      return res.json({
        success: true,
        message: "Cookies extracted successfully from Chrome! Try your link again.",
        details: stdout,
      });
    }

    return res.status(400).json({
      success: false,
      message: "No Twitter/X cookies found. Make sure you are logged into x.com in Chrome, then run this again as Administrator.",
      details: stderr || stdout,
    });
  } catch (err) {
    const output = err.stdout || err.stderr || err.message || "";
    if (output.includes("Administrator") || output.includes("admin")) {
      return res.status(403).json({
        success: false,
        message: "Cookie extraction requires Administrator privileges. Please run the backend server as Administrator, or export cookies manually.",
      });
    }
    return res.status(500).json({
      success: false,
      message: "Failed to extract cookies: " + (err.message || "Unknown error"),
    });
  }
});

router.use("/history", historyRoutes);
router.use("/contact", contactRoutes);

module.exports = router;
