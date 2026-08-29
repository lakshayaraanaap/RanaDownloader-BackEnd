require("../helpers/env");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer, stopTestServer } = require("../helpers/server");

let ctx;

test.before(async () => {
  ctx = await startTestServer();
});

test.after(async () => {
  await stopTestServer(ctx.server);
});

test("auth limiter returns 429 after AUTH_RATE_LIMIT_MAX attempts", async () => {
  const email = `limitme_${Date.now()}@example.com`; // never registered → 401s
  let lastStatus = 0;
  let lastBody = null;
  const max = Number.parseInt(process.env.AUTH_RATE_LIMIT_MAX, 10) || 20;
  for (let i = 0; i < max + 1; i++) {
    const res = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "Wrong!Password1" }),
    });
    lastStatus = res.status;
    lastBody = await res.json();
  }
  assert.equal(lastStatus, 429);
  // The message window is derived from the configured RATE_LIMIT_WINDOW_MS,
  // never a hardcoded literal.
  assert.match(String(lastBody?.message || ""), /after \d+ minutes/);
});

test("general limiter still lets health probes through (skip list)", async () => {
  const res = await fetch(`${ctx.baseUrl}/health`);
  assert.equal(res.status, 200);
  const ready = await fetch(`${ctx.baseUrl}/ready`);
  // MongoDB is up in this test env; /ready reaches the readiness handler
  // without being rate-limited regardless of the dependency states.
  assert.ok([200, 503].includes(ready.status));
});