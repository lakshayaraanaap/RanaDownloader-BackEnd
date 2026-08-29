const nodemailer = require("nodemailer");
const env = require("../config/env");
const logger = require("../utils/logger");

let transporter = null;

const getTransporter = () => {
  if (!transporter) {
    // If SMTP is not configured, return a mock transporter that resolves immediately
    if (!env.SMTP_HOST) {
      logger.warn('SMTP not configured – emails are disabled in this environment');
      transporter = {
        sendMail: () => Promise.resolve({ messageId: 'mock' })
      };
      return transporter;
    }
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    });
  }
  return transporter;
};

const sendMail = async ({ to, subject, html }) => {
  try {
    const info = await getTransporter().sendMail({
      from: env.EMAIL_FROM,
      to,
      subject,
      html,
    });
    logger.info(`Email sent to ${to}: ${info.messageId}`);
    return info;
  } catch (error) {
    logger.error(`Email send failed to ${to}: ${error.message}`);
    throw error;
  }
};

const sendPasswordResetEmail = async (to, resetToken) => {
  const resetUrl = `${env.APP_URL}/reset-password?token=${resetToken}`;

  return sendMail({
    to,
    subject: "RanaDownloader - Password Reset",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #333;">Password Reset Request</h2>
        <p>You requested a password reset for your RanaDownloader account.</p>
        <p>Click the button below to reset your password. This link expires in <strong>15 minutes</strong>.</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${resetUrl}"
             style="background-color: #4CAF50; color: white; padding: 12px 24px;
                    text-decoration: none; border-radius: 4px; font-weight: bold;">
            Reset Password
          </a>
        </div>
        <p style="color: #666; font-size: 13px;">
          If you didn't request this, please ignore this email. Your password will remain unchanged.
        </p>
        <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
        <p style="color: #999; font-size: 12px;">RanaDownloader Team</p>
      </div>
    `,
  });
};

const htmlEscape = (value) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

const sendWelcomeEmail = async (to, name) => {
  return sendMail({
    to,
    subject: "Welcome to RanaDownloader!",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #333;">Welcome, ${htmlEscape(name)}!</h2>
        <p>Your RanaDownloader account has been created successfully.</p>
        <p>You can now analyze media URLs and manage your download history.</p>
        <p style="color: #666; font-size: 13px;">
          If you have any questions, feel free to reach out via our contact form.
        </p>
        <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
        <p style="color: #999; font-size: 12px;">RanaDownloader Team</p>
      </div>
    `,
  });
};

module.exports = { sendPasswordResetEmail, sendWelcomeEmail };
