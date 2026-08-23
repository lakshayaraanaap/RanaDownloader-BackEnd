const userService = require("../services/user.service");
const { sendSuccess } = require("../utils/response");

/**
 * GET /api/users/profile
 */
const getProfile = async (req, res, next) => {
  try {
    const user = await userService.getProfile(req.user._id);
    return sendSuccess(res, { data: user });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/users/profile
 */
const updateProfile = async (req, res, next) => {
  try {
    const user = await userService.updateProfile(req.user._id, req.body);
    return sendSuccess(res, {
      message: "Profile updated successfully",
      data: user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/users/profile
 */
const deleteProfile = async (req, res, next) => {
  try {
    await userService.deleteProfile(req.user._id);
    return sendSuccess(res, { message: "Account deleted successfully" });
  } catch (error) {
    next(error);
  }
};

module.exports = { getProfile, updateProfile, deleteProfile };
