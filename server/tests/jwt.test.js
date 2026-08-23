const { test, describe } = require("node:test");
const assert = require("node:assert");

// Provide strong secrets before the env module loads.
process.env.JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-test-refresh-test-refresh-9876543210";

const {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  hashToken,
} = require("../utils/jwt");
const { AppError } = require("../utils/errorFormatter");

describe("jwt utils", () => {
  test("access token round-trips and carries id + role", () => {
    const token = generateAccessToken("507f1f77bcf86cd799439011", "user");
    const decoded = verifyAccessToken(token);
    assert.strictEqual(decoded.id, "507f1f77bcf86cd799439011");
    assert.strictEqual(decoded.role, "user");
  });

  test("refresh token round-trips", () => {
    const token = generateRefreshToken("507f1f77bcf86cd799439011");
    const decoded = verifyRefreshToken(token);
    assert.strictEqual(decoded.id, "507f1f77bcf86cd799439011");
  });

  test("tampered tokens are rejected with AppError 401", () => {
    const token = generateAccessToken("abc123", "user");
    assert.throws(() => verifyAccessToken(token + "x"), (err) => err instanceof AppError && err.statusCode === 401);
    assert.throws(() => verifyAccessToken("garbage.token.here"), (err) => err instanceof AppError && err.statusCode === 401);
    assert.throws(() => verifyRefreshToken("garbage.token.here"), (err) => err instanceof AppError && err.statusCode === 401);
  });

  test("hashToken is a deterministic sha256 hex digest", () => {
    const h1 = hashToken("token-value");
    const h2 = hashToken("token-value");
    const h3 = hashToken("other-value");
    assert.strictEqual(h1, h2);
    assert.notStrictEqual(h1, h3);
    assert.match(h1, /^[a-f0-9]{64}$/);
  });

  test("hashToken differs from its input (safe for at-rest storage)", () => {
    const raw = generateRefreshToken("user_1");
    assert.notStrictEqual(hashToken(raw), raw);
  });
});
