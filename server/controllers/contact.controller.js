const contactService = require("../services/contact.service");
const { sendSuccess } = require("../utils/response");

/**
 * POST /api/contact
 */
const createContact = async (req, res, next) => {
  try {
    const contact = await contactService.createContact(req.body);
    return sendSuccess(res, {
      statusCode: 201,
      message: "Message sent successfully",
      data: contact,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { createContact };
