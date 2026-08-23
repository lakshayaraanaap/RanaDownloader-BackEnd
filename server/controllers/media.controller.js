const mediaService = require("../services/media.service");
const { sendSuccess } = require("../utils/response");

/**
 * POST /api/media/analyze
 */
const analyze = async (req, res, next) => {
  try {
    const userId = req.user?._id || null;
    const result = await mediaService.analyzeUrl(userId, req.body.url);
    return sendSuccess(res, {
      message: "URL analyzed successfully",
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { analyze };
