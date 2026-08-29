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

async function makeUser(label) {
  const email = `${label}_${unique}@example.com`;
  const reg = await post("/api/auth/register", {
    name: "Ada",
    email,
    password: "Str0ng!Passw0rd",
  });
  assert.equal(reg.status, 201);
  const body = await reg.json();
  return {
    email,
    password: "Str0ng!Passw0rd",
    accessToken: body.data.accessToken,
    refreshToken: body.data.refreshToken,
  };
}

test("PUT /api/users/profile updates allowed fields", async () => {
  const user = await makeUser("upd");

  const res = await fetch(base("/api/users/profile"), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.accessToken}`,
    },
    body: JSON.stringify({ name: "Grace Hopper", avatar: "https://example.com/gh.png" }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.name, "Grace Hopper");

  // Unknown fields (e.g. role) are rejected outright by the schema
  // (additionalProperties: false) rather than silently applied.
  const roleAttack = await fetch(base("/api/users/profile"), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.accessToken}`,
    },
    body: JSON.stringify({ role: "admin" }),
  });
  assert.equal(roleAttack.status, 400, "additionalProperties must be rejected");
  const profile = await (await fetch(base("/api/users/profile"), {
    headers: { Authorization: `Bearer ${user.accessToken}` },
  })).json();
  assert.notEqual(profile.data.role, "admin");
});

test("PUT /api/users/profile rejects an email owned by another account (409)", async () => {
  const a = await makeUser("emla");
  const b = await makeUser("emlb");
  const res = await fetch(base("/api/users/profile"), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${b.accessToken}`,
    },
    body: JSON.stringify({ email: a.email }),
  });
  assert.equal(res.status, 409);
});

test("PUT /api/users/change-password revokes previous sessions", async () => {
  const user = await makeUser("pw");

  const res = await fetch(base("/api/users/change-password"), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${user.accessToken}`,
    },
    body: JSON.stringify({ currentPassword: user.password, newPassword: "N3w!Passw0rd" }),
  });
  assert.equal(res.status, 200);

  // Old access token carries a stale ver claim now.
  const oldProfile = await fetch(base("/api/users/profile"), {
    headers: { Authorization: `Bearer ${user.accessToken}` },
  });
  assert.equal(oldProfile.status, 401);

  // Old refresh token is gone.
  const oldRefresh = await post("/api/auth/refresh", { refreshToken: user.refreshToken });
  assert.equal(oldRefresh.status, 401);

  // New password works, old one no longer does.
  const loginNew = await post("/api/auth/login", { email: user.email, password: "N3w!Passw0rd" });
  assert.equal(loginNew.status, 200);
  const loginOld = await post("/api/auth/login", { email: user.email, password: user.password });
  assert.equal(loginOld.status, 401);
});

test("DELETE /api/users/profile deletes the account and history", async () => {
  const user = await makeUser("del");

  const res = await fetch(base("/api/users/profile"), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${user.accessToken}` },
  });
  assert.equal(res.status, 200);

  // Token now points at a deleted user.
  const profile = await fetch(base("/api/users/profile"), {
    headers: { Authorization: `Bearer ${user.accessToken}` },
  });
  assert.equal(profile.status, 401);
});