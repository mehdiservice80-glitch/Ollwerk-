import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { query } from "../db.js";
import { audit } from "../logger.js";
import { addToSuppressionList, looksLikeOptOut } from "./suppression.js";
import { notify } from "./notifications.js";

function getImapConfig() {
  if (!process.env.IMAP_HOST || process.env.IMAP_HOST === "imap.example.com") {
    throw new Error("IMAP is not configured — set real IMAP_* values in .env before monitoring responses.");
  }
  return {
    host: process.env.IMAP_HOST,
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.IMAP_USER, pass: process.env.IMAP_PASSWORD },
    logger: false,
  };
}

async function matchLeadForEmail(fromAddress) {
  const { rows } = await query(`SELECT id FROM leads WHERE lower(contact_email) = lower($1) LIMIT 1`, [fromAddress]);
  return rows[0]?.id || null;
}

// mailparser's linkify-it dependency has a known quadratic-complexity DoS on
// adversarial input (GHSA-v245-v573-v5vm), unpatched in a version that's
// still compatible with mailparser's CJS require — see docs/ARCHITECTURE.md.
// Inbound mail is untrusted (anyone can email the monitored inbox), so bound
// both the size we'll parse and the time we'll wait, instead of letting one
// hostile message hang the whole job.
const MAX_PARSE_BYTES = 2 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 10_000;

async function parseWithGuards(buffer) {
  if (buffer.length > MAX_PARSE_BYTES) throw new Error(`message exceeds ${MAX_PARSE_BYTES} byte parse limit`);
  return Promise.race([
    simpleParser(buffer),
    new Promise((_, reject) => setTimeout(() => reject(new Error("mail parse timed out")), PARSE_TIMEOUT_MS)),
  ]);
}

export async function checkResponses({ maxMessages = 50 } = {}) {
  const client = new ImapFlow(getImapConfig());
  const stats = { checked: 0, matched: 0, opt_outs: 0 };
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      const uids = await client.search({ seen: false });
      const toProcess = uids.slice(-maxMessages);
      for (const uid of toProcess) {
        stats.checked++;
        const raw = await client.download(uid);
        let parsed;
        try {
          parsed = await parseWithGuards(raw.content);
        } catch (err) {
          await audit("inbound_parse_failed", { details: { uid, error: err.message } });
          await client.messageFlagsAdd(uid, ["\\Seen"]); // don't retry a poison message forever
          continue;
        }
        const fromAddress = parsed.from?.value?.[0]?.address;
        if (!fromAddress) continue;

        const leadId = await matchLeadForEmail(fromAddress);
        if (!leadId) continue;
        stats.matched++;

        const text = parsed.text || "";
        await query(
          `INSERT INTO interactions (lead_id, direction, type, content, meta) VALUES ($1,'inbound','email',$2,$3)`,
          [leadId, text, JSON.stringify({ subject: parsed.subject, from: fromAddress })]
        );

        if (looksLikeOptOut(text)) {
          stats.opt_outs++;
          await addToSuppressionList({ email: fromAddress, reason: "unsubscribed", addedBy: "response_monitor" });
          await query(`UPDATE leads SET status = 'suppressed', updated_at = now() WHERE id = $1`, [leadId]);
          await query(`UPDATE followups SET status = 'cancelled' WHERE lead_id = $1 AND status = 'pending'`, [leadId]);
        } else {
          await query(`UPDATE leads SET status = 'replied', updated_at = now() WHERE id = $1`, [leadId]);
          await query(`UPDATE followups SET status = 'cancelled' WHERE lead_id = $1 AND status = 'pending'`, [leadId]);
          await notify("reply_received", `Antwort erhalten von ${fromAddress}: "${text.slice(0, 200)}"`);
        }
        await audit("inbound_reply_processed", { entityType: "lead", entityId: leadId, details: { fromAddress, optOut: looksLikeOptOut(text) } });
        await client.messageFlagsAdd(uid, ["\\Seen"]);
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return stats;
}
