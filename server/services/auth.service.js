const crypto = require("crypto");
const User = require("../models/User");
const { AppError } = require("../utils/errorFormatter");
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  hashToken,
} = require("../utils/jwt");
const { sendPasswordResetEmail, sendWelcomeEmail } = require("./email.service");

/**
 * Register a new user.
 */
const register = async ({ name, email, password }) => {
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new AppError("Email already registered", 409);
  }

  // role is never taken from the request — accounts always start as "user"
  const user = await User.create({ name, email, password });
  // Fresh accounts start at tokenVersion 0 — no explicit select needed, but
  // normalize undefined just in case of legacy documents.
  user.tokenVersion = user.tokenVersion || 0;

  const accessToken = generateAccessToken(user._id, user.role, user.tokenVersion);
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion);

  user.refreshToken = hashToken(refreshToken);
  await user.save({ validateModifiedOnly: true });

  sendWelcomeEmail(user.email, user.name).catch(() => {});

  return { user, accessToken, refreshToken };
};

/**
 * Login a user.
 */
const login = async ({ email, password }) => {
  // tokenVersion (select:false) must be loaded so issued tokens carry the
  // correct `ver` claim — otherwise a post-revocation login locks the user out.
  const user = await User.findOne({ email }).select("+password +tokenVersion");
  if (!user) {
    throw new AppError("Invalid email or password", 401);
  }

  const isPasswordValid = await user.comparePassword(password);
  if (!isPasswordValid) {
    throw new AppError("Invalid email or password", 401);
  }

  const accessToken = generateAccessToken(user._id, user.role, user.tokenVersion);
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion);

  user.refreshToken = hashToken(refreshToken);
  await user.save({ validateModifiedOnly: true });

  return { user, accessToken, refreshToken };
};

/**
 * Logout a user by clearing their refresh token.
 */
const logout = async (userId) => {
  const user = await User.findById(userId).select("+tokenVersion");
  if (!user) {
    throw new AppError("User not found", 404);
  }

  user.refreshToken = null;
  // Logout revokes the current session.
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save({ validateModifiedOnly: true });
};

/**
 * Refresh access token using a valid refresh token.
 * The token's `ver` claim must match the user's current tokenVersion —
 * a mismatch means the session (and every other one) was revoked.
 */
const refreshTokens = async (refreshToken) => {
  const decoded = verifyRefreshToken(refreshToken);
  const user = await User.findById(decoded.id).select("+refreshToken +tokenVersion");

  if (!user || user.refreshToken !== hashToken(refreshToken)) {
    throw new AppError("Invalid refresh token", 401);
  }
  if ((decoded.ver ?? 0) !== (user.tokenVersion || 0)) {
    throw new AppError("Session has been revoked. Please log in again.", 401);
  }

  const newAccessToken = generateAccessToken(user._id, user.role, user.tokenVersion);
  const newRefreshToken = generateRefreshToken(user._id, user.tokenVersion);

  user.refreshToken = hashToken(newRefreshToken);
  await user.save({ validateModifiedOnly: true });

  return { accessToken: newAccessToken, refreshToken: newRefreshToken };
};

/**
 * Generate a password reset token.
 */
const forgotPassword = async (email) => {
  const user = await User.findOne({ email });
  if (!user) {
    return;
  }

  const resetToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = crypto
    .createHash("sha256")
    .update(resetToken)
    .digest("hex");

  user.passwordResetToken = hashedToken;
  user.passwordResetExpires = Date.now() + 15 * 60 * 1000;
  await user.save({ validateModifiedOnly: true });

  sendPasswordResetEmail(user.email, resetToken).catch(() => {});

  return resetToken;
};

/**
 * Reset password using token.
 */
const resetPassword = async (token, newPassword) => {
  const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

  const user = await User.findOne({
    passwordResetToken: hashedToken,
    passwordResetExpires: { $gt: Date.now() },
  }).select("+passwordResetToken +passwordResetExpires +tokenVersion");

  if (!user) {
    throw new AppError("Invalid or expired reset token", 400);
  }

  user.password = newPassword;
  user.passwordResetToken = undefined;
  user.passwordResetExpires = undefined;
  user.refreshToken = undefined;
  // Password reset revokes every previously issued session.
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();

  const accessToken = generateAccessToken(user._id, user.role, user.tokenVersion);
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion);

  user.refreshToken = hashToken(refreshToken);
  await user.save({ validateModifiedOnly: true });

  return { user, accessToken, refreshToken };
};

module.exports = {
  register,
  login,
  logout,
  refreshTokens,
  forgotPassword,
  resetPassword,
};
