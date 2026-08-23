const Contact = require("../models/Contact");

/**
 * Create a new contact message.
 */
const createContact = async ({ name, email, subject, message }) => {
  const contact = await Contact.create({ name, email, subject, message });
  return contact;
};

module.exports = { createContact };
