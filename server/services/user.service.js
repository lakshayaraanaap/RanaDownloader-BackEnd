const User = require("../models/User");
const DownloadHistory = require("../models/DownloadHistory");
const { AppError } = require("../utils/errorFormatter");
const { comparePassword } = require("../utils/password");

/**
 * Get a user profile by ID.
 */
const getProfile = async (userId) => {
  const user = await User.findById(userId);
  if (!user) {
    throw new AppError("User not found", 404);
  }
  return user;
};

/**
 * Update user profile fields.
 */
const updateProfile = async (userId, updates) => {
  const allowedFields = ["name", "email", "avatar"];
  const filteredUpdates = {};

  for (const field of allowedFields) {
    if (updates[field] !== undefined) {
      filteredUpdates[field] = updates[field];
    }
  }

  if (filteredUpdates.email) {
    const existing = await User.findOne({
      email: filteredUpdates.email,
      _id: { $ne: userId },
    });
    if (existing) {
      throw new AppError("Email already in use", 409);
    }
  }

  const user = await User.findByIdAndUpdate(userId, filteredUpdates, {
    new: true,
    runValidators: true,
  });

  if (!user) {
    throw new AppError("User not found", 404);
  }

  return user;
};

/**
 * Change user password.
 */
const changePassword = async (userId, currentPassword, newPassword) => {
  // tokenVersion must be loaded (select:false) so the bump below actually
  // increments the stored value.
  const user = await User.findById(userId).select("+password +tokenVersion");
  if (!user) {
    throw new AppError("User not found", 404);
  }

  const isMatch = await comparePassword(currentPassword, user.password);
  if (!isMatch) {
    throw new AppError("Current password is incorrect", 401);
  }

  user.password = newPassword;
  user.refreshToken = null;
  // A password change revokes every previously issued session.
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();

  return user;
};

/**
 * Revoke every issued session for a user ("log out everywhere").
 */
const revokeAllSessions = async (userId) => {
  const user = await User.findById(userId).select("+tokenVersion +refreshToken");
  if (!user) {
    throw new AppError("User not found", 404);
  }
  user.refreshToken = null;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save({ validateModifiedOnly: true });
  return user;
};

/**
 * Delete a user account. Download history rows referencing the account are
 * cascade-deleted so no orphaned personal data survives.
 */
const deleteProfile = async (userId) => {
  const user = await User.findByIdAndDelete(userId);
  if (!user) {
    throw new AppError("User not found", 404);
  }
  await DownloadHistory.deleteMany({ userId });
  return user;
};

module.exports = { getProfile, updateProfile, changePassword, revokeAllSessions, deleteProfile };
