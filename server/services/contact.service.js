const Contact = require("../models/Contact");
const { AppError } = require("../utils/errorFormatter");

// Abuse controls: per-email cooldown + rolling hourly/daily caps.
// NOTE: These controls use persistent database storage via direct queries
// on the Contact collection, NOT in-memory counters. This ensures abuse
// limits persist across server restarts and cannot be bypassed by
// restarting the application.
const COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes between messages
const HOURLY_CAP = 3;
const DAILY_CAP = 10;

/**
 * Create a new contact message, enforcing anti-abuse limits.
 *
 * Abuse prevention strategy:
 * 1. Cooldown: Minimum time between messages from same email
 * 2. Hourly limit: Maximum messages per hour from same email
 * 3. Daily limit: Maximum messages per day from same email
 *
 * All limits are enforced by querying the Contact collection directly,
 * ensuring persistence across server restarts.
 */
const createContact = async ({ name, email, subject, message }) => {
  const now = Date.now();
  const today = new Date(now - 24 * 60 * 60 * 1000);
  const hourAgo = new Date(now - 60 * 60 * 1000);

  // Execute all queries in parallel for efficiency
  const [lastFromEmail, hourlyCount, dailyCount] = await Promise.all([
    // Get most recent message from this email to check cooldown
    Contact.findOne({ email }).sort({ createdAt: -1 }).select("createdAt").lean(),

    // Count messages from this email in the last hour
    Contact.countDocuments({
      email,
      createdAt: { $gte: hourAgo },
    }),

    // Count messages from this email in the last day
    Contact.countDocuments({
      email,
      createdAt: { $gte: today },
    }),
  ]);

  // Enforce cooldown period
  if (lastFromEmail && now - lastFromEmail.createdAt.getTime() < COOLDOWN_MS) {
    throw new AppError(
      "You just sent a message. Please wait a few minutes before sending another.",
      429
    );
  }

  // Enforce hourly limit
  if (hourlyCount >= HOURLY_CAP) {
    throw new AppError("Too many messages sent this hour. Please try again later.", 429);
  }

  // Enforce daily limit
  if (dailyCount >= DAILY_CAP) {
    throw new AppError("Daily message limit reached. Please try again tomorrow.", 429);
  }

  // Create and return the new contact message
  const contact = await Contact.create({ name, email, subject, message });
  return contact;
};

module.exports = { createContact };
