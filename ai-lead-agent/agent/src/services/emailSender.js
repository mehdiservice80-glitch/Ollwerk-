import nodemailer from "nodemailer";
import { query } from "../db.js";
import { audit } from "../logger.js";
import { isSuppressed } from "./suppression.js";
import { settings } from "../config.js";

let transporter = null;
function getTransporter() {
  if (!process.env.SMTP_HOST || process.env.SMTP_HOST === "smtp.example.com") {
    throw new Error("SMTP is not configured — set real SMTP_* values in .env before sending email.");
  }
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === "true",
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
    });
  }
  return transporter;
}

async function sentToday() {
  const { rows } = await query(
    `SELECT count(*) FROM messages WHERE status = 'sent' AND sent_at > now() - interval '24 hours'`
  );
  return Number(rows[0].count);
}

export async function sendMessage(messageId) {
  const { rows } = await query(
    `SELECT m.*, l.contact_email, l.company_name, l.id AS lead_id
     FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.id = $1`,
    [messageId]
  );
  const msg = rows[0];
  if (!msg) throw new Error(`Message ${messageId} not found`);

  if (await isSuppressed(msg.contact_email)) {
    await query(`UPDATE messages SET status = 'failed', error = 'recipient suppressed' WHERE id = $1`, [messageId]);
    await audit("message_send_blocked_suppressed", { entityType: "message", entityId: messageId });
    return { sent: false, reason: "suppressed" };
  }

  if ((await sentToday()) >= settings.maxEmailsPerDay) {
    await audit("message_send_rate_limited", { entityType: "message", entityId: messageId });
    return { sent: false, reason: "daily_limit_reached" };
  }

  const transport = getTransporter();
  const messageIdHeader = `<${msg.id}@ai-lead-agent>`;
  await transport.sendMail({
    from: `${process.env.SMTP_FROM_NAME} <${process.env.SMTP_FROM_EMAIL}>`,
    to: msg.contact_email,
    subject: msg.subject,
    text: msg.body,
    messageId: messageIdHeader,
  });

  await query(`UPDATE messages SET status = 'sent', sent_at = now(), thread_id = $2 WHERE id = $1`, [messageId, messageIdHeader]);
  await query(`UPDATE leads SET status = 'messaged', updated_at = now() WHERE id = $1`, [msg.lead_id]);
  await query(
    `INSERT INTO interactions (lead_id, message_id, direction, type, content) VALUES ($1,$2,'outbound','email',$3)`,
    [msg.lead_id, messageId, msg.body]
  );
  await audit("message_sent", { entityType: "message", entityId: messageId, details: { to: msg.contact_email } });

  await query(
    `INSERT INTO followups (lead_id, message_id, scheduled_at, attempt_number) VALUES ($1,$2, now() + ($3 || ' days')::interval, 1)`,
    [msg.lead_id, messageId, String(settings.followUpDelayDays)]
  );

  return { sent: true };
}

// Called on a schedule (n8n cron) — sends everything eligible per policy.
export async function processOutbox() {
  const statusFilter = settings.autoSend
    ? `m.status = 'pending_review' AND s.score >= $1`
    : `m.status = 'queued'`;
  const params = settings.autoSend ? [settings.autoSendMinScore] : [];

  const { rows } = await query(
    `SELECT m.id FROM messages m
     LEFT JOIN LATERAL (SELECT score FROM lead_scores WHERE lead_id = m.lead_id ORDER BY scored_at DESC LIMIT 1) s ON true
     WHERE ${statusFilter}
     ORDER BY m.generated_at ASC LIMIT $${params.length + 1}`,
    [...params, settings.maxEmailsPerDay]
  );

  const results = [];
  for (const row of rows) {
    try {
      results.push({ messageId: row.id, ...(await sendMessage(row.id)) });
    } catch (err) {
      await query(`UPDATE messages SET status = 'failed', error = $2 WHERE id = $1`, [row.id, err.message]);
      await audit("message_send_failed", { entityType: "message", entityId: row.id, details: { error: err.message } });
      results.push({ messageId: row.id, sent: false, error: err.message });
    }
  }
  return results;
}

export async function approveMessage(messageId) {
  await query(`UPDATE messages SET status = 'queued' WHERE id = $1 AND status = 'pending_review'`, [messageId]);
  await audit("message_approved", { entityType: "message", entityId: messageId });
}

export async function rejectMessage(messageId, reason) {
  await query(`UPDATE messages SET status = 'failed', error = $2 WHERE id = $1`, [messageId, reason || "rejected_by_reviewer"]);
  await audit("message_rejected", { entityType: "message", entityId: messageId, details: { reason } });
}
