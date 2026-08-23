const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);

const registerSchema = {
  type: "object",
  required: ["name", "email", "password"],
  properties: {
    name: { type: "string", minLength: 2, maxLength: 50 },
    email: { type: "string", format: "email" },
    password: { type: "string", minLength: 8, maxLength: 128 },
  },
  additionalProperties: false,
};

const loginSchema = {
  type: "object",
  required: ["email", "password"],
  properties: {
    email: { type: "string", format: "email" },
    password: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
};

const forgotPasswordSchema = {
  type: "object",
  required: ["email"],
  properties: {
    email: { type: "string", format: "email" },
  },
  additionalProperties: false,
};

const resetPasswordSchema = {
  type: "object",
  required: ["token", "password"],
  properties: {
    token: { type: "string", minLength: 1 },
    password: { type: "string", minLength: 8, maxLength: 128 },
  },
  additionalProperties: false,
};

const changePasswordSchema = {
  type: "object",
  required: ["currentPassword", "newPassword"],
  properties: {
    currentPassword: { type: "string", minLength: 1 },
    newPassword: { type: "string", minLength: 8, maxLength: 128 },
  },
  additionalProperties: false,
};

const refreshSchema = {
  type: "object",
  required: ["refreshToken"],
  properties: {
    refreshToken: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
};

module.exports = {
  register: ajv.compile(registerSchema),
  login: ajv.compile(loginSchema),
  forgotPassword: ajv.compile(forgotPasswordSchema),
  resetPassword: ajv.compile(resetPasswordSchema),
  changePassword: ajv.compile(changePasswordSchema),
  refresh: ajv.compile(refreshSchema),
};
