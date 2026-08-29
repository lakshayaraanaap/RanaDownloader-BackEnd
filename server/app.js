const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const crypto = require("crypto");
const env = require("./config/env");
const routes = require("./routes");
const errorHandler = require("./middleware/error.middleware");
const requestLogger = require("./middleware/logger.middleware");
const { generalLimiter } = require("./middleware/rateLimiter.middleware");

const app = express();

// Behind a reverse proxy (Render's edge, nginx, etc.) this makes req.ip
// reflect the real client IP so rate limiting keys correctly. Only enabled
// when TRUST_PROXY is set (auto-on for Render); see server/config/env.js.
if (env.TRUST_PROXY) {
  app.set("trust proxy", 1);
}

// Security headers. CSP is disabled: this is a JSON/stream API consumed by
// the SPA frontend — there is no HTML to protect. Revisit if it ever
// serves HTML pages.
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: false,
  })
);

// Correlate every request across log lines + expose to clients.
app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.id);
  next();
});

// CORS
const allowedOrigins = env.CORS_ORIGIN.split(",").map((o) => o.trim());
// Any localhost/loopback origin is trusted in development so the app works
// whether the browser reaches it via localhost, 127.0.0.1, or [::1] — and on
// whatever ephemeral port local dev servers/tests bind.
const isLoopbackOrigin = (origin) => {
  try {
    const { hostname } = new URL(origin);
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1"
    );
  } catch {
    return false;
  }
};
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin) || (env.NODE_ENV !== "production" && isLoopbackOrigin(origin))) {
        callback(null, true);
      } else {
        const err = new Error("Origin not allowed by CORS");
        err.statusCode = 403;
        callback(err);
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

// Compression (skip binary streams like video/audio downloads)
app.use(
  compression({
    filter: (req, res) => {
      if (req.path === "/api/download" || req.path.startsWith("/api/download/")) return false;
      return compression.filter(req, res);
    },
  })
);

// Body parsing
app.use(express.json({ limit: "50kb" }));
app.use(express.urlencoded({ extended: true, limit: "50kb" }));

// HTTP request logging
app.use(requestLogger);

// Rate limiting
app.use(generalLimiter);

// Health check endpoint (liveness only — no dependency checks)
app.get("/health", (req, res) => {
  const { commit } = require("./config/buildInfo");
  res.status(200).json({
    success: true,
    message: "RanaDownloader API is running",
    data: { commit },
  });
});

// Readiness probe: verifies MongoDB connectivity and required media
// dependencies (yt-dlp, ffmpeg, ffprobe, bundled Chromium).
const { readinessHandler } = require("./controllers/health.controller");
app.get("/ready", readinessHandler);

// API routes
app.use("/api", routes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`,
  });
});

// Global error handler
app.use(errorHandler);

module.exports = app;
