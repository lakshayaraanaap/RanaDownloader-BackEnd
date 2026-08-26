const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const env = require("../config/env");
const { AppError } = require("./errorFormatter");

/**
 * Hash a token for at-rest storage. A database leak must not yield usable
 * refresh tokens, so only SHA-256 digests are persisted.
 */
const hashToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

/**
 * Generate an access token. `tokenVersion` is embedded as the `ver` claim so
 * the auth middleware can reject tokens issued before a revocation event.
 */
const generateAccessToken = (userId, role, tokenVersion = 0) => {
  return jwt.sign({ id: userId, role, ver: tokenVersion }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
  });
};

/**
 * Generate a refresh token. A random `jti` guarantees every issued token is
 * unique even within the same second, so rotation is always observable and a
 * replayed token can never match the newly stored hash.
 */
const generateRefreshToken = (userId, tokenVersion = 0) => {
  return jwt.sign(
    { id: userId, ver: tokenVersion, jti: crypto.randomBytes(16).toString("hex") },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN }
  );
};

/**
 * Verify an access token.
 */
const verifyAccessToken = (token) => {
  try {
    return jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] });
  } catch (error) {
    throw new AppError("Invalid or expired access token", 401);
  }
};

/**
 * Verify a refresh token.
 */
const verifyRefreshToken = (token) => {
  try {
    return jwt.verify(token, env.JWT_REFRESH_SECRET, { algorithms: ["HS256"] });
  } catch (error) {
    throw new AppError("Invalid or expired refresh token", 401);
  }
};

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  hashToken,
};
