const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);

// PUT /api/users/profile — all fields optional, but at least one must be
// supplied so an empty PATCH is rejected.
const updateProfileSchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 2, maxLength: 50 },
    email: { type: "string", format: "email", maxLength: 254 },
    avatar: {
      anyOf: [
        { type: "string", format: "uri", maxLength: 2048 },
        { type: "string", enum: [""] },
        { type: "null" },
      ],
    },
  },
  additionalProperties: false,
  anyOf: [{ required: ["name"] }, { required: ["email"] }, { required: ["avatar"] }],
};

const validateUpdateProfile = ajv.compile(updateProfileSchema);

module.exports = { validateUpdateProfile };
