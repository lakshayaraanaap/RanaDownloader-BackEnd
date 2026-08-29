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

async function submit(email, overrides = {}) {
  return fetch(base("/api/contact"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Fan",
      email,
      subject: "Feedback",
      message: "This is a genuinely useful message.",
      ...overrides,
    }),
  });
}

test("POST /api/contact accepts a valid message (201)", async () => {
  const res = await submit(`fan_${Date.now()}@example.com`);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.message, "Message sent successfully");
});

test("POST /api/contact 429s on repeat messages from the same email (cooldown)", async () => {
  const email = `cooldown_${Date.now()}@example.com`;
  const first = await submit(email);
  assert.equal(first.status, 201);
  const second = await submit(email);
  assert.equal(second.status, 429);
  const third = await submit(email, { subject: "Second message" });
  assert.equal(third.status, 429, "cooldown applies even with different content");
});

test("POST /api/contact rejects malformed payloads (400)", async () => {
  const bad = await fetch(base("/api/contact"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "X", email: "not-an-email", subject: "Hi", message: "short" }),
  });
  assert.equal(bad.status, 400);
});