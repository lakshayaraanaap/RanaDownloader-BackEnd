const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

// Test bootstrap must happen before requiring the app: rate limits are read
// at module load and NODE_ENV=test silences error logging.
process.env.NODE_ENV = "test";
process.env.AUTH_RATE_LIMIT_MAX = "1000";
process.env.RATE_LIMIT_MAX = "10000";

const connectDB = require("../config/db");
const app = require("../app");
const User = require("../models/User");
const DownloadHistory = require("../models/DownloadHistory");

let server;
let baseUrl;
const runId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const password = "Sup3rSecret!pass";
const email = `integration_${runId}@example.com`;
const emailB = `integration_${runId}b@example.com`;
let accessToken; // main user (A)
let tokenB; // second user (B)
let userIdB;

async function call(method, path, { token, body, origin } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json, headers: res.headers };
}

before(async () => {
  await connectDB();
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await User.deleteMany({ email: { $regex: /^integration_\d+.*@example\.com$/ } });
  // Best-effort cleanup of fixture rows left behind by failed runs.
  await DownloadHistory.deleteMany({
    originalUrl: { $in: ["https://example.com/video/1", "https://example.com/video/2"] },
  });
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.connection.close();
});

describe("GET /health", () => {
  it("returns 200 with success payload", async () => {
    const r = await call("GET", "/health");
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
  });
});

describe("GET /ready", () => {
  it("reports component status without crashing on missing deps", async () => {
    const r = await call("GET", "/ready");
    assert.ok([200, 503].includes(r.status), `got ${r.status}`);
    const components = r.body.data.components;
    for (const key of ["mongodb", "ytdlp", "ffmpeg", "ffprobe", "chromium"]) {
      assert.ok(key in components, `${key} reported`);
    }
    // MongoDB must be up — the test suite itself depends on it.
    assert.equal(components.mongodb, "up");
  });
});

describe("auth flow", () => {
  it("registers a new user (201)", async () => {
    const r = await call("POST", "/api/auth/register", {
      body: { name: `Integration ${runId}`, email, password },
    });
    assert.equal(r.status, 201);
    assert.ok(r.body.data.accessToken, "accessToken returned");
    assert.ok(!r.body.data.user.password, "password never serialized");
  });

  it("rejects duplicate registration with 409", async () => {
    const r = await call("POST", "/api/auth/register", {
      body: { name: "Dup", email, password },
    });
    assert.equal(r.status, 409);
  });

  it("rejects invalid payloads with 400", async () => {
    const bad = await call("POST", "/api/auth/register", {
      body: { name: "x", email: "not-an-email", password: "short" },
    });
    assert.equal(bad.status, 400);

    const injection = await call("POST", "/api/auth/login", {
      body: { email: { $ne: null }, password },
    });
    assert.equal(injection.status, 400, "NoSQL operator object rejected");
  });

  it("logs in with correct credentials", async () => {
    const r = await call("POST", "/api/auth/login", {
      body: { email, password },
    });
    assert.equal(r.status, 200);
    accessToken = r.body.data.accessToken;
    assert.ok(accessToken);
  });

  it("gives identical errors for wrong password vs unknown user", async () => {
    const wrongPw = await call("POST", "/api/auth/login", {
      body: { email, password: "WrongPassword!123" },
    });
    const unknown = await call("POST", "/api/auth/login", {
      body: { email: `nouser_${runId}@example.com`, password: "Whatever!123" },
    });
    assert.equal(wrongPw.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrongPw.body.message, unknown.body.message, "no user enumeration");
  });
});

describe("refresh token rotation + session revocation", () => {
  let refreshTokenB;

  before(async () => {
    const reg = await call("POST", "/api/auth/register", {
      body: { name: `Integration B ${runId}`, email: emailB, password },
    });
    assert.equal(reg.status, 201);
    tokenB = reg.body.data.accessToken;
    refreshTokenB = reg.body.data.refreshToken;
    const me = await User.findOne({ email: emailB });
    userIdB = String(me._id);
  });

  it("rotates refresh tokens; a used token cannot be replayed", async () => {
    const first = await call("POST", "/api/auth/refresh", {
      body: { refreshToken: refreshTokenB },
    });
    assert.equal(first.status, 200);
    assert.ok(first.body.data.accessToken);
    assert.notEqual(first.body.data.refreshToken, refreshTokenB, "refresh token rotated");

    const replay = await call("POST", "/api/auth/refresh", {
      body: { refreshToken: refreshTokenB },
    });
    assert.ok([400, 401].includes(replay.status), "replayed refresh token rejected");
  });

  it("logout-all revokes the access and refresh tokens", async () => {
    const freshLogin = await call("POST", "/api/auth/login", {
      body: { email: emailB, password },
    });
    const access = freshLogin.body.data.accessToken;
    const refresh = freshLogin.body.data.refreshToken;

    const out = await call("POST", "/api/auth/logout-all", { token: access });
    assert.equal(out.status, 200);

    assert.equal(
      (await call("GET", "/api/users/profile", { token: access })).status,
      401,
      "access token revoked after logout-all"
    );
    const ref = await call("POST", "/api/auth/refresh", {
      body: { refreshToken: refresh },
    });
    assert.ok([400, 401].includes(ref.status), "refresh token revoked after logout-all");
  });
});

describe("protected routes", () => {
  it("401 without token / malformed token", async () => {
    assert.equal((await call("GET", "/api/users/profile")).status, 401);
    assert.equal(
      (await call("GET", "/api/users/profile", { token: "garbage.token.here" })).status,
      401
    );
  });

  it("returns profile with valid token", async () => {
    const r = await call("GET", "/api/users/profile", { token: accessToken });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.email, email);
  });

  it("history requires auth; works when authenticated", async () => {
    assert.equal((await call("GET", "/api/history")).status, 401);
    const ok = await call("GET", "/api/history", { token: accessToken });
    assert.equal(ok.status, 200);
  });

  it("history deletion is scoped to the owner", async () => {
    // B's earlier tokens were revoked by the logout-all test — mint a fresh one.
    const relogin = await call("POST", "/api/auth/login", {
      body: { email: emailB, password },
    });
    assert.equal(relogin.status, 200);
    tokenB = relogin.body.data.accessToken;

    const entry = await DownloadHistory.create({
      userId: userIdB,
      originalUrl: "https://example.com/video/1",
      platform: "example",
      title: "B's entry",
    });

    const stolen = await call("DELETE", `/api/history/${entry._id}`, { token: accessToken });
    assert.equal(stolen.status, 404, "another user's history entry is invisible");

    const owner = await call("DELETE", `/api/history/${entry._id}`, { token: tokenB });
    assert.ok([200, 204].includes(owner.status), "owner can delete own entry");
  });
});

describe("profile update validation", () => {
  it("400 for too-short names / unknown fields / empty updates", async () => {
    assert.equal(
      (await call("PUT", "/api/users/profile", { token: accessToken, body: { name: "A" } })).status,
      400
    );
    assert.equal(
      (
        await call("PUT", "/api/users/profile", {
          token: accessToken,
          body: { name: "Valid Name", role: "admin" },
        })
      ).status,
      400,
      "unknown fields rejected"
    );
    assert.equal(
      (await call("PUT", "/api/users/profile", { token: accessToken, body: {} })).status,
      400,
      "empty update rejected"
    );
  });

  it("200 for a valid update and value persisted", async () => {
    const r = await call("PUT", "/api/users/profile", {
      token: accessToken,
      body: { name: `Integration ${runId} Renamed` },
    });
    assert.equal(r.status, 200);

    const profile = await call("GET", "/api/users/profile", { token: accessToken });
    assert.match(profile.body.data.name, /Renamed$/);
  });
});

describe("analyze + security guards", () => {
  it("400 for unsupported URL instead of 500", async () => {
    const r = await call("POST", "/api/analyze", {
      body: { url: "https://example.com/video/123" },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.success, false);
  });

  it("blocks SSRF attempts against loopback/metadata targets", async () => {
    for (const target of ["http://127.0.0.1:9/x", "http://169.254.169.254/latest/meta-data"]) {
      const r = await call("POST", "/api/download/direct?mediaUrl=" + encodeURIComponent(target));
      assert.notEqual(r.status, 500, `SSRF target must not be fetched: ${target}`);
    }
  });

  it("reports a real error for unpipeable mediaUrl-only direct downloads", async () => {
    // Public but not a media file — pipe fails; must NOT say
    // "Unsupported platform" and must not be a 500.
    const r = await call(
      "GET",
      "/api/download/direct?mediaUrl=" + encodeURIComponent("https://example.com/nonexistent.mp4")
    );
    assert.notEqual(r.status, 500);
    assert.match(String(r.body.message || ""), /could not fetch this media url/i);
  });

  it("validates download payloads before doing work", async () => {
    assert.equal((await call("POST", "/api/download", { body: {} })).status, 400);
    assert.equal(
      (
        await call("POST", "/api/download", {
          body: { url: "https://x.test/v.mp4", cookies: "c".repeat(5000) },
        })
      ).status,
      400
    );
    assert.equal((await call("GET", "/api/download/direct")).status, 400);
    assert.equal(
      (await call("GET", "/api/download/direct?url=https%3A%2F%2Fx.test%2Fa&cookies=sid%3D1"))
        .status,
      400,
      "cookies are never accepted via query string"
    );
  });

  it("413 (not 500) for oversized JSON bodies", async () => {
    const big = "x".repeat(60 * 1024); // > 50kb limit
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://x.com/a", note: big }),
    });
    assert.equal(res.status, 413);
  });

  it("400 for malformed JSON bodies", async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"email": broken',
    });
    assert.equal(res.status, 400);
  });

  it("404 for unknown routes", async () => {
    const r = await call("GET", "/api/definitely-not-a-route");
    assert.equal(r.status, 404);
  });
});

describe("CORS enforcement", () => {
  it("rejects disallowed origins with 403 and no ACAO header", async () => {
    const evil = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers.get("access-control-allow-origin"), null);

    const preflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "POST",
      },
    });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  });

  it("allows loopback origins in non-production and echoes the origin", async () => {
    const good = await fetch(`${baseUrl}/health`, { headers: { Origin: baseUrl } });
    assert.equal(good.status, 200);
    assert.equal(good.headers.get("access-control-allow-origin"), baseUrl);
  });
});

describe("contact + account lifecycle", () => {
  it("accepts contact submissions but enforces per-email cooldowns", async () => {
    const payload = {
      name: "Integration Tester",
      email: `contact_${runId}@example.com`,
      subject: "Integration test",
      message: "Automated integration test message.",
    };
    const first = await call("POST", "/api/contact", { body: payload });
    assert.ok([200, 201].includes(first.status), `expected 2xx, got ${first.status}`);

    const immediateSecond = await call("POST", "/api/contact", { body: payload });
    assert.equal(immediateSecond.status, 429, "duplicate within cooldown window rejected");
  });

  it("changes password, revoking pre-change tokens", async () => {
    const changed = await call("PUT", "/api/users/change-password", {
      token: accessToken,
      body: { currentPassword: password, newPassword: "An0therSecret!pass" },
    });
    assert.equal(changed.status, 200);

    const stale = await call("GET", "/api/users/profile", { token: accessToken });
    assert.equal(stale.status, 401, "tokens issued before the change are revoked");

    const relogin = await call("POST", "/api/auth/login", {
      body: { email, password: "An0therSecret!pass" },
    });
    assert.equal(relogin.status, 200);
    accessToken = relogin.body.data.accessToken;
  });

  it("deletes the account, its history, and revokes access", async () => {
    const me = await User.findOne({ email });
    assert.ok(me, "user exists before deletion");
    const myId = me._id;

    await DownloadHistory.create({
      userId: myId,
      originalUrl: "https://example.com/video/2",
      platform: "example",
      title: "to be cascade-deleted",
    });
    assert.ok(await DownloadHistory.countDocuments({ userId: myId }));

    const del = await call("DELETE", "/api/users/profile", { token: accessToken });
    assert.ok([200, 204].includes(del.status), `delete failed: ${del.status}`);

    const after = await call("GET", "/api/users/profile", { token: accessToken });
    assert.equal(after.status, 401, "deleted user's token must stop working");

    assert.equal(
      await DownloadHistory.countDocuments({ userId: myId }),
      0,
      "history rows cascade-deleted with the account"
    );
  });
});
