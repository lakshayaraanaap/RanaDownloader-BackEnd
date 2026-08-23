const historyService = require("../services/history.service");
const { sendSuccess, sendPaginated, getPaginationParams } = require("../utils/response");

/**
 * GET /api/history
 */
const getHistory = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req.query);
    const { data, total } = await historyService.getHistory(req.user._id, {
      page,
      limit,
      skip,
    });
    return sendPaginated(res, { data, total, page, limit });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/history/:id
 */
const deleteHistory = async (req, res, next) => {
  try {
    await historyService.deleteHistory(req.user._id, req.params.id);
    return sendSuccess(res, { message: "History entry deleted successfully" });
  } catch (error) {
    next(error);
  }
};

module.exports = { getHistory, deleteHistory };
