const mongoose = require("mongoose");
const { DOWNLOAD_STATUS } = require("../config/constants");

const downloadHistorySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    originalUrl: {
      type: String,
      required: [true, "Original URL is required"],
      trim: true,
    },
    platform: {
      type: String,
      required: [true, "Platform is required"],
      trim: true,
    },
    title: {
      type: String,
      default: null,
    },
    thumbnail: {
      type: String,
      default: null,
    },
    status: {
      type: String,
      enum: Object.values(DOWNLOAD_STATUS),
      default: DOWNLOAD_STATUS.ANALYZED,
    },
  },
  {
    timestamps: true,
  }
);

downloadHistorySchema.index({ userId: 1, createdAt: -1 });
downloadHistorySchema.index({ userId: 1, platform: 1 });

module.exports = mongoose.model("DownloadHistory", downloadHistorySchema);
