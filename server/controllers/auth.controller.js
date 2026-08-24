const authService = require("../services/auth.service");
const userService = require("../services/user.service");
const { sendSuccess } = require("../utils/response");

/**
 * POST /api/auth/register
 */
const register = async (req, res, next) => {
  try {
    const { user, accessToken, refreshToken } = await authService.register(
      req.body
    );
    return sendSuccess(res, {
      statusCode: 201,
      message: "Registration successful",
      data: { user, accessToken, refreshToken },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/login
 */
const login = async (req, res, next) => {
  try {
    const { user, accessToken, refreshToken } = await authService.login(
      req.body
    );
    return sendSuccess(res, {
      message: "Login successful",
      data: { user, accessToken, refreshToken },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/logout
 */
const logout = async (req, res, next) => {
  try {
    await authService.logout(req.user._id);
    return sendSuccess(res, { message: "Logged out successfully" });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/logout-all
 * Revokes every issued session for the account.
 */
const logoutAll = async (req, res, next) => {
  try {
    await userService.revokeAllSessions(req.user._id);
    return sendSuccess(res, { message: "All sessions have been revoked" });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/refresh
 */
const refresh = async (req, res, next) => {
  try {
    const tokens = await authService.refreshTokens(req.body.refreshToken);
    return sendSuccess(res, {
      message: "Tokens refreshed successfully",
      data: tokens,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/forgot-password
 */
const forgotPassword = async (req, res, next) => {
  try {
    await authService.forgotPassword(req.body.email);
    return sendSuccess(res, {
      message: "If the email exists, a reset link has been sent",
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/reset-password
 */
const resetPassword = async (req, res, next) => {
  try {
    const { token, password } = req.body;
    const result = await authService.resetPassword(token, password);
    return sendSuccess(res, {
      message: "Password reset successful",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/users/change-password (requires auth)
 */
const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    await userService.changePassword(
      req.user._id,
      currentPassword,
      newPassword
    );
    return sendSuccess(res, { message: "Password changed successfully" });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  register,
  login,
  logout,
  logoutAll,
  refresh,
  forgotPassword,
  resetPassword,
  changePassword,
};
