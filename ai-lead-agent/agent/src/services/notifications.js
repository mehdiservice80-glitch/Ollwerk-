import nodemailer from "nodemailer";
import { query } from "../db.js";
import { logger } from "../logger.js";

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || token.startsWith("REPLACE_") || !chatId || chatId.startsWith("REPLACE_")) {
    logger.warn("telegram_not_configured", { text });
    return false;
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  return res.ok;
}

// Notification-only mailer, separate from the outreach SMTP transport so a
// misconfigured outreach account never silently kills alerting too.
async function sendEmailAlert(subject, text) {
  if (!process.env.SMTP_HOST || process.env.SMTP_HOST === "smtp.example.com") {
    logger.warn("email_alert_not_configured", { subject });
    return false;
  }
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
  });
  await transport.sendMail({
    from: `${process.env.SMTP_FROM_NAME} <${process.env.SMTP_FROM_EMAIL}>`,
    to: process.env.SMTP_FROM_EMAIL,
    subject: `[AI Lead Agent] ${subject}`,
    text,
  });
  return true;
}

export async function notify(event, message) {
  const results = await Promise.allSettled([sendTelegram(`[${event}] ${message}`), sendEmailAlert(event, message)]);
  const channel = results[0].status === "fulfilled" && results[0].value ? "telegram" : "email";
  await query(`INSERT INTO notifications_log (channel, target, content, status) VALUES ($1,$2,$3,'sent')`, [
    channel,
    event,
    message,
  ]).catch(() => {});
  return results;
}
