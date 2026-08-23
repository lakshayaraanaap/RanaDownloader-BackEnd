const DownloadHistory = require("../models/DownloadHistory");
const { AppError } = require("../utils/errorFormatter");

/**
 * Get download history for a user with pagination.
 */
const getHistory = async (userId, { limit, skip }) => {
  const [data, total] = await Promise.all([
    DownloadHistory.find({ userId })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    DownloadHistory.countDocuments({ userId }),
  ]);

  return { data, total };
};

/**
 * Delete a history entry by ID, ensuring ownership.
 */
const deleteHistory = async (userId, historyId) => {
  const entry = await DownloadHistory.findOneAndDelete({
    _id: historyId,
    userId,
  });

  if (!entry) {
    throw new AppError("History entry not found", 404);
  }

  return entry;
};

module.exports = { getHistory, deleteHistory };
