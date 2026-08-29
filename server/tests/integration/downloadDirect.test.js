require("../helpers/env");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer, stopTestServer } = require("../helpers/server");
const { startFixtureServer } = require("../helpers/fixture");

let ctx;
let fixture;
const FIXTURE_BODY = "hello-from-fixture\n";

test.before(async () => {
  ctx = await startTestServer();
  fixture = await startFixtureServer();
  process.env.SSRF_ALLOW_LOOPBACK = "1";
});

test.after(async () => {
  await stopTestServer(ctx.server);
  await new Promise((resolve) => fixture.srv.close(resolve));
});

test("POST /api/analyze never fetches an internal/loopback URL (platform detection guards first)", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: `http://127.0.0.1:${fixture.port}/file.txt` }),
  });
  assert.equal(res.status, 400);
  assert.equal(fixture.requests.length, 0, "fixture server must receive zero requests");
});

test("GET /api/download/direct pipes a loopback mediaUrl when SSRF loopback is allowed (test mode)", async () => {
  const res = await fetch(
    `${ctx.baseUrl}/api/download/direct?mediaUrl=${encodeURIComponent(`http://127.0.0.1:${fixture.port}/file.txt`)}&ext=txt&filename=test-file&mime=text/plain`
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), FIXTURE_BODY);
  const disposition = res.headers.get("content-disposition") || "";
  assert.ok(disposition.includes("test-file.txt"), disposition);
  assert.equal(fixture.requests.filter((u) => u.startsWith("/file.txt")).length, 1);
});

test("GET /api/download/direct rejects loopback mediaUrl when SSRF loopback is disallowed", async () => {
  process.env.SSRF_ALLOW_LOOPBACK = "0";
  const res = await fetch(
    `${ctx.baseUrl}/api/download/direct?mediaUrl=${encodeURIComponent(`http://127.0.0.1:${fixture.port}/file.txt`)}&ext=txt`
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.ok(/blocked media url host/i.test(JSON.stringify(body)), JSON.stringify(body));
  process.env.SSRF_ALLOW_LOOPBACK = "1";
});

test("GET /api/download/direct rejects clearly-private and metadata hosts", async () => {
  const attempts = [
    "http://169.254.169.254/latest/meta-data",
    "http://10.0.0.5/admin",
    "http://[::1]:7777/x",
    "http://localhost:9090/x",
  ];
  for (const u of attempts) {
    const res = await fetch(`${ctx.baseUrl}/api/download/direct?mediaUrl=${encodeURIComponent(u)}&ext=mp4`);
    assert.ok([400, 502].includes(res.status), `${u} -> ${res.status}`);
  }
  assert.equal(fixture.requests.length, 1, "only the allowed pipe reached the fixture");
});

test("GET /api/download/direct requires url or mediaUrl", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/download/direct`);
  assert.equal(res.status, 400);
});