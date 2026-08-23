const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);

const contactSchema = {
  type: "object",
  required: ["name", "email", "subject", "message"],
  properties: {
    name: { type: "string", minLength: 2, maxLength: 100 },
    email: { type: "string", format: "email" },
    subject: { type: "string", minLength: 3, maxLength: 200 },
    message: { type: "string", minLength: 10, maxLength: 5000 },
  },
  additionalProperties: false,
};

module.exports = {
  contact: ajv.compile(contactSchema),
};
