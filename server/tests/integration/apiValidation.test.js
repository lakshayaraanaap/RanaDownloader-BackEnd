require("../helpers/env");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { startTestServer, stopTestServer } = require("../helpers/server");

let ctx;
const base = (p) => `${ctx.baseUrl}${p}`;
const unique = Date.now();

test.before(async () => {
  ctx = await startTestServer();
});

test.after(async () => {
  await stopTestServer(ctx.server);
});

async function post(p, body, opts = {}) {
  return fetch(base(p), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
}

test("unknown routes return a JSON 404", async () => {
  const res = await fetch(base("/api/no-such-thing"));
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.match(body.message, /not found/);
});

test("OPTIONS preflight is answered with CORS headers", async () => {
  const res = await fetch(base("/api/auth/login"), {
    method: "OPTIONS",
    headers: {
      Origin: "http://localhost:5173",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,authorization",
    },
  });
  assert.ok([200, 204].includes(res.status));
  const acao = res.headers.get("access-control-allow-origin");
  assert.equal(acao, "http://localhost:5173", "allowed origin must echo back");
  assert.match(res.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(res.headers.get("access-control-allow-headers") || "", /content-type/i);
});

test("CORS rejects a disallowed origin", async () => {
  const res = await fetch(base("/api/auth/login"), {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example.com",
      "Access-Control-Request-Method": "POST",
    },
  });
  assert.equal(res.status, 403);
});

test("malformed JSON returns 400, not 500", async () => {
  const res = await fetch(base("/api/auth/login"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not valid json",
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.message, "Invalid JSON payload");
});

test("empty and missing bodies are rejected by schema validation", async () => {
  const empty = await post("/api/auth/login", null);
  assert.equal(empty.status, 400);
  const blank = await post("/api/auth/login", {});
  assert.equal(blank.status, 400);
});

test("oversized payloads are rejected with 413", async () => {
  const res = await fetch(base("/api/contact"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "X",
      email: "big@example.com",
      subject: "Huge",
      message: "a".repeat(60 * 1024), // > 50kb body limit
    }),
  });
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.match(body.message, /maximum allowed size/i);
});

test("forgot-password never reveals whether the email exists", async () => {
  const known = await post("/api/auth/forgot-password", { email: `ghost_${unique}@example.com` });
  assert.equal(known.status, 200);
  const ghost = await post("/api/auth/forgot-password", { email: "definitely-not-registered@example.com" });
  assert.equal(ghost.status, 200);
  const bodies = await Promise.all([known.json(), ghost.json()]);
  assert.deepEqual(bodies[0].message, bodies[1].message);
});

test("reset-password with a bogus token returns 400", async () => {
  const res = await post("/api/auth/reset-password", { token: "nope", password: "New!Str0ng1" });
  assert.equal(res.status, 400);
});

test("history requires auth and paginates", async () => {
  const anon = await fetch(base("/api/history"));
  assert.equal(anon.status, 401);

  const reg = await post("/api/auth/register", {
    name: "Hist",
    email: `hist_${unique}@example.com`,
    password: "Str0ng!Passw0rd",
  });
  const { accessToken } = (await reg.json()).data;

  const list = await fetch(base("/api/history?page=1&limit=10"), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assert.equal(list.status, 200);
  const body = await list.json();
  assert.ok(Array.isArray(body.data));
  assert.equal(body.data.length, 0);
  assert.ok(typeof body.meta?.total === "number");
  assert.equal(body.meta.total, 0);
  assert.equal(body.meta.page, 1);
  assert.equal(body.meta.limit, 10);
});

test("deleting a foreign/unknown history id returns 404", async () => {
  const reg = await post("/api/auth/register", {
    name: "Hist2",
    email: `hist2_${unique}@example.com`,
    password: "Str0ng!Passw0rd",
  });
  const { accessToken } = (await reg.json()).data;
  const res = await fetch(base("/api/history/64b000000000000000000000"), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.status, 404);
});

test("logout-all revokes every existing session", async () => {
  const email = `all_${unique}@example.com`;
  await post("/api/auth/register", { name: "All", email, password: "Str0ng!Passw0rd" });
  const login1 = await (await post("/api/auth/login", { email, password: "Str0ng!Passw0rd" })).json();
  const login2 = await (await post("/api/auth/login", { email, password: "Str0ng!Passw0rd" })).json();

  const out = await post("/api/auth/logout-all", {}, {
    headers: { Authorization: `Bearer ${login1.data.accessToken}` },
  });
  assert.equal(out.status, 200);

  // Both previously-issued access tokens are now revoked, as is the refresh.
  const p1 = await fetch(base("/api/users/profile"), {
    headers: { Authorization: `Bearer ${login1.data.accessToken}` },
  });
  const p2 = await fetch(base("/api/users/profile"), {
    headers: { Authorization: `Bearer ${login2.data.accessToken}` },
  });
  assert.equal(p1.status, 401);
  assert.equal(p2.status, 401);

  const refresh = await post("/api/auth/refresh", { refreshToken: login1.data.refreshToken });
  assert.equal(refresh.status, 401);
});