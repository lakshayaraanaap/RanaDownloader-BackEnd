require("../server/tests/helpers/env");

// Lightweight performance / resource measurement for the API.
//
//   node scripts/perf.js [requests]
//
// Measures: cold-start time to listening, RSS/heap/external after boot and
// after a request, and a latency percentile distribution of the /health and
// /api/auth/login endpoints (N requests, default 60).

const { startTestServer, stopTestServer } = require("../server/tests/helpers/server");
const env = require("../server/config/env");

const N = Math.max(10, parseInt(process.argv[2], 10) || 60);

function percentiles(ms) {
  const s = [...ms].sort((a, b) => a - b);
  const p = (q) => s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))].toFixed(1);
  const mean = (s.reduce((a, b) => a + b, 0) / s.length).toFixed(1);
  return `min=${s[0].toFixed(1)} p50=${p(50)} p95=${p(95)} p99=${p(99)} max=${s[s.length - 1].toFixed(1)}ms mean=${mean}ms`;
}

async function benchGet(baseUrl, path, requests) {
  const ms = [];
  for (let i = 0; i < requests; i++) {
    const t = Date.now();
    const res = await fetch(`${baseUrl}${path}`);
    await res.arrayBuffer();
    ms.push(Date.now() - t);
  }
  return ms;
}

async function benchAuth(baseUrl, requests) {
  const ms = [];
  const email = `perf_${Date.now()}@example.com`;
  for (let i = 0; i < requests; i++) {
    const t = Date.now();
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "NopeNope1!" }),
    });
    await res.arrayBuffer();
    ms.push(Date.now() - t);
  }
  return ms;
}

async function main() {
  const t0 = Date.now();
  const ctx = await startTestServer();
  const bootMs = Date.now() - t0;

  // Warm up mongo + load heavy services through a real request.
  const ready = await fetch(`${ctx.baseUrl}/ready`);
  const readyMs = Date.now() - t0;
  await ready.arrayBuffer();

  const m0 = process.memoryUsage();
  global.gc && global.gc();

  const healthMs = await benchGet(ctx.baseUrl, "/health", N);
  const authMs = await benchAuth(ctx.baseUrl, Math.max(10, Math.round(N / 2)));
  const m1 = process.memoryUsage();

  console.log("\n========== PERFORMANCE ==========");
  console.log(`mode             : NODE_ENV=${env.NODE_ENV} requests=${N}`);
  console.log(`cold boot        : ${bootMs}ms to listening (Mongo connect + service require)`);
  console.log(`+/ready deps     : +${readyMs - bootMs}ms to verify mongodb/yt-dlp/ffmpeg/ffprobe (chromium bundled)`);
  console.log(`memory (post-warm): rss=${(m0.rss / 1048576).toFixed(1)}MB heapUsed=${(m0.heapUsed / 1048576).toFixed(1)}MB external=${(m0.external / 1048576).toFixed(1)}MB`);
  console.log(`memory (post-N)   : rss=${(m1.rss / 1048576).toFixed(1)}MB heapUsed=${(m1.heapUsed / 1048576).toFixed(1)}MB external=${(m1.external / 1048576).toFixed(1)}MB`);
  console.log(`/health latency  : ${percentiles(healthMs)}`);
  console.log(`/login latency   : ${percentiles(authMs)} (wrong-password 401 path)`);
  console.log("===================================");

  await stopTestServer(ctx.server);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});