const Contact = require("../models/Contact");
const { AppError } = require("../utils/errorFormatter");

// Abuse controls: per-email cooldown + rolling hourly/daily caps.
const COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes between messages
const HOURLY_CAP = 3;
const DAILY_CAP = 10;

/**
 * Create a new contact message, enforcing anti-abuse limits.
 */
const createContact = async ({ name, email, subject, message }) => {
  const now = Date.now();

  const [lastFromEmail, hourlyCount, dailyCount] = await Promise.all([
    Contact.findOne({ email }).sort({ createdAt: -1 }).select("createdAt").lean(),
    Contact.countDocuments({
      email,
      createdAt: { $gte: new Date(now - 60 * 60 * 1000) },
    }),
    Contact.countDocuments({
      email,
      createdAt: { $gte: new Date(now - 24 * 60 * 60 * 1000) },
    }),
  ]);

  if (lastFromEmail && now - lastFromEmail.createdAt.getTime() < COOLDOWN_MS) {
    throw new AppError(
      "You just sent a message. Please wait a few minutes before sending another.",
      429
    );
  }
  if (hourlyCount >= HOURLY_CAP) {
    throw new AppError("Too many messages sent this hour. Please try again later.", 429);
  }
  if (dailyCount >= DAILY_CAP) {
    throw new AppError("Daily message limit reached. Please try again tomorrow.", 429);
  }

  const contact = await Contact.create({ name, email, subject, message });
  return contact;
};

module.exports = { createContact };
