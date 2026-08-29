require("../helpers/env");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  hashToken,
} = require("../../utils/jwt");
const env = require("../../config/env");

test("access tokens carry id/role/ver and verify", () => {
  const token = generateAccessToken("u1", "user", 3);
  const decoded = verifyAccessToken(token);
  assert.equal(decoded.id, "u1");
  assert.equal(decoded.role, "user");
  assert.equal(decoded.ver, 3);
});

test("refresh tokens are unique (jti) and verify", () => {
  const a = generateRefreshToken("u1", 0);
  const b = generateRefreshToken("u1", 0);
  assert.notEqual(a, b);
  const decoded = verifyRefreshToken(a);
  assert.equal(decoded.id, "u1");
  assert.ok(decoded.jti);
});

test("verify rejects tokens signed for the wrong purpose (cross-secret)", () => {
  const refresh = generateRefreshToken("u1", 0);
  const otherSecret = { secret: env.JWT_REFRESH_SECRET };
  // Signing an access-shaped token with the refresh secret must not verify as access token
  const forgery = jwt.sign({ id: "u1" }, otherSecret.secret, { expiresIn: "1m" });
  assert.throws(() => verifyAccessToken(forgery), /Invalid or expired access token/);
  assert.throws(() => verifyAccessToken(garbage()), /Invalid or expired access token/);
  assert.throws(() => verifyRefreshToken(aGarbage()), /Invalid or expired refresh token/);

  function garbage() {
    return "not.a.jwt";
  }
  function aGarbage() {
    return "nope.nope.nope";
  }
  void refresh;
});

test("hashToken is a stable sha256 digest", () => {
  assert.equal(hashToken("abc"), require("crypto").createHash("sha256").update("abc").digest("hex"));
  assert.notEqual(hashToken("abc"), "abc");
});