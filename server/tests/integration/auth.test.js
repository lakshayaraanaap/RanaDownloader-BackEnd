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

async function post(p, body, token) {
  return fetch(base(p), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

test("POST /api/auth/register creates a user and returns tokens", async () => {
  const email = `reg_${unique}@example.com`;
  const res = await post("/api/auth/register", {
    name: "Test User",
    email,
    password: "Str0ng!Passw0rd",
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.ok(body.data?.accessToken);
  assert.ok(body.data?.refreshToken);
});

test("POST /api/auth/register rejects duplicate email and weak passwords", async () => {
  const email = `dup_${unique}@example.com`;
  const first = await post("/api/auth/register", { name: "Bobby", email, password: "Str0ng!Passw0rd" });
  const firstBody = await first.text();
  assert.equal(first.status, 201, `seed register failed: ${first.status} ${firstBody}`);
  const dup = await post("/api/auth/register", { name: "Bobby", email, password: "Str0ng!Passw0rd" });
  assert.equal(dup.status, 409);

  const weak = await post("/api/auth/register", { name: "C", email: `weak_${unique}@example.com`, password: "abc" });
  assert.ok([400, 422].includes(weak.status));
});

test("POST /api/auth/login + refresh + logout flow", async () => {
  const email = `flow_${unique}@example.com`;
  await post("/api/auth/register", { name: "Flow", email, password: "Str0ng!Passw0rd" });

  const login = await (await post("/api/auth/login", { email, password: "Str0ng!Passw0rd" })).json();
  assert.equal(login.success, true);
  const access = login.data.accessToken;
  const refresh = login.data.refreshToken;

  const profile = await fetch(base("/api/users/profile"), { headers: { Authorization: `Bearer ${access}` } });
  assert.equal(profile.status, 200);

  const badToken = await fetch(base("/api/users/profile"), { headers: { Authorization: "Bearer not.a.real.jwt" } });
  assert.equal(badToken.status, 401);

  const refreshed = await (await post("/api/auth/refresh", { refreshToken: refresh })).json();
  assert.equal(refreshed.success, true);
  assert.ok(refreshed.data.accessToken);

  const logout = await post("/api/auth/logout", {}, access);
  assert.equal(logout.status, 200);

  // Refresh token is now hashed-cleared (rotated away) — replay must fail
  const replay = await post("/api/auth/refresh", { refreshToken: refresh });
  assert.equal(replay.status, 401);
});

test("POST /api/auth/login rejects wrong password (401)", async () => {
  const email = `badpw_${unique}@example.com`;
  await post("/api/auth/register", { name: "P", email, password: "Str0ng!Passw0rd" });
  const res = await post("/api/auth/login", { email, password: "WrongPassword!" });
  assert.equal(res.status, 401);
});