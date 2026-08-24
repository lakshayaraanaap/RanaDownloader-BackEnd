const User = require("../models/User");
const { verifyAccessToken } = require("../utils/jwt");
const { AppError } = require("../utils/errorFormatter");

// tokenVersion is select:false — it must be explicitly requested to check
// the `ver` claim embedded in tokens.
const USER_FIELDS = "+tokenVersion";

/**
 * Protect routes - require a valid JWT access token.
 * Tokens issued before a revocation event (password change/reset, logout-all)
 * carry a stale `ver` claim and are rejected.
 */
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppError("Access denied. No token provided.", 401);
    }

    const token = authHeader.split(" ")[1];
    const decoded = verifyAccessToken(token);

    const user = await User.findById(decoded.id).select(USER_FIELDS);
    if (!user) {
      throw new AppError("User no longer exists.", 401);
    }
    if ((decoded.ver ?? 0) !== (user.tokenVersion || 0)) {
      throw new AppError("Session has been revoked. Please log in again.", 401);
    }

    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Attach req.user when a valid Bearer token is present; otherwise continue
 * anonymously instead of rejecting the request. Revoked sessions are treated
 * as anonymous on public endpoints.
 */
const optionalAuthenticate = async (req, _res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return next();

    const token = authHeader.split(" ")[1];
    if (!token) return next();

    let decoded;
    try {
      decoded = verifyAccessToken(token);
    } catch {
      // Invalid or expired token: treat the caller as anonymous rather than
      // failing an otherwise-public endpoint.
      return next();
    }

    const user = await User.findById(decoded.id).select(USER_FIELDS);
    if (user && (decoded.ver ?? 0) === (user.tokenVersion || 0)) {
      req.user = user;
    }
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to check if user has required role(s)
 *role(s)*.
 * @param {...string} allowedRoles - Roles that are allowed to access the route
 */
const authorize = (...allowedRoles) => {
  return async (req, res, next) => {
    try {
      // If no roles specified, allow any authenticated user
      if (allowedRoles.length === 0) {
        if (!req.user) {
          throw new AppError("Access denied. No token provided.", 401);
        }
        return next();
      }

      // Check if user is authenticated
      if (!req.user) {
        throw new AppError("Access denied. No token provided.", 401);
      }

      // Check if user's role is in allowed roles
      if (!allowedRoles.includes(req.user.role)) {
        throw new AppError("Access denied. Insufficient permissions.", 403);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

module.exports = { authenticate, optionalAuthenticate, authorize };
