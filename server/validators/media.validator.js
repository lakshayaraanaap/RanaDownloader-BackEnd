const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);

const analyzeSchema = {
  type: "object",
  required: ["url"],
  properties: {
    url: { type: "string", format: "uri" },
  },
  additionalProperties: false,
};

module.exports = {
  analyze: ajv.compile(analyzeSchema),
};
