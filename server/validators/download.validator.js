const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);

/**
 * Shared property definitions for the two download endpoints.
 * `url` is a page URL; `mediaUrl` is a pre-resolved direct CDN URL.
 */
const urlProperty = {
  type: "string",
  pattern: "^https?:\\/\\/\\S+$",
  maxLength: 2048,
};

const downloadProperties = {
  url: urlProperty,
  mediaUrl: urlProperty,
  quality: { type: "string", maxLength: 40 },
  mode: { type: "string", enum: ["video", "image", "audio"] },
  ext: { type: "string", pattern: "^[A-Za-z0-9]{1,8}$" },
  filename: { type: "string", maxLength: 200 },
  mime: { type: "string", maxLength: 100 },
  referer: { ...urlProperty, maxLength: 2048 },
};

// POST /api/download — body. Cookies are accepted here (never via query).
const downloadBodySchema = {
  type: "object",
  required: ["url"],
  properties: {
    ...downloadProperties,
    cookies: { type: "string", maxLength: 4096 },
  },
  additionalProperties: false,
  anyOf: [{ required: ["url"] }],
};

// GET /api/download/direct — query string. Note: no cookies allowed.
const downloadDirectQuerySchema = {
  type: "object",
  properties: downloadProperties,
  additionalProperties: false,
  anyOf: [{ required: ["url"] }, { required: ["mediaUrl"] }],
};

const validateDownloadBody = ajv.compile(downloadBodySchema);
const validateDownloadDirectQuery = ajv.compile(downloadDirectQuerySchema);

module.exports = { validateDownloadBody, validateDownloadDirectQuery };
