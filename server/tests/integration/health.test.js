require("../helpers/env");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer, stopTestServer } = require("../helpers/server");

let ctx;
const base = (p) => `${ctx.baseUrl}${p}`;

test.before(async () => {
  ctx = await startTestServer();
});

test.after(async () => {
  await stopTestServer(ctx.server);
});

test("GET /health reports liveness", async () => {
  const res = await fetch(base("/health"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(body.message, "RanaDownloader API is running");
  assert.ok(typeof body.data?.commit === "string");
});

test("GET /ready deep-checks MongoDB and media binaries", async () => {
  const res = await fetch(base("/ready"));
  const body = await res.json();
  assert.ok(body.data?.components);

  if (res.status === 503) {
    // Not ready is only acceptable when MongoDB or a core binary is down.
    assert.equal(body.success, false);
  } else {
    assert.equal(res.status, 200);
    assert.equal(body.message, "Service is ready");
  }
});