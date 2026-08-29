// MUST be required before any server module in a test process.
// Sets a hermetic test environment (each node:test file runs in its own
// process, so these values apply with no cross-file leakage).
process.env.NODE_ENV = "test";
// A dedicated per-process database keeps test files (each in its own process)
// from clobbering one another's data when the runner executes them in parallel.
process.env.MONGODB_URI =
  process.env.MONGODB_URI ||
  `mongodb://localhost:27017/ranadownloader_test_${process.pid}`;
process.env.SSRF_ALLOW_LOOPBACK = "1";
process.env.AUTH_RATE_LIMIT_MAX = "20";
process.env.CONTACT_RATE_LIMIT_MAX = "50";
process.env.ANALYZE_RATE_LIMIT_MAX = "100";
process.env.DOWNLOAD_RATE_LIMIT_MAX = "100";
process.env.RATE_LIMIT_MAX = "1000";
process.env.RATE_LIMIT_WINDOW_MS = "900000";
process.env.LOG_LEVEL = "error";
process.env.COBALT_FALLBACK_ENABLED = "0";
process.env.YTDLP_PROXY = "";
process.env.PROXY_POOL_OFF = "1";