const bcrypt = require("bcrypt");

/**
 * Compare a plain-text password with a hashed password.
 * (Hashing happens automatically in the User model's pre-save hook.)
 */
const comparePassword = async (plainPassword, hashedPassword) => {
  return bcrypt.compare(plainPassword, hashedPassword);
};

module.exports = { comparePassword };
