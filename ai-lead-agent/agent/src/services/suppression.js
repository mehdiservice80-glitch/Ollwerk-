import { query } from "../db.js";
import { audit } from "../logger.js";

export async function isSuppressed(email) {
  if (!email) return false;
  const domain = email.split("@")[1]?.toLowerCase();
  const res = await query(
    `SELECT 1 FROM suppression_list WHERE lower(email) = lower($1) OR (domain IS NOT NULL AND domain = $2) LIMIT 1`,
    [email, domain]
  );
  return res.rows.length > 0;
}

export async function addToSuppressionList({ email = null, domain = null, reason = "manual", addedBy = "system" }) {
  if (!email && !domain) throw new Error("email or domain required");
  await query(
    `INSERT INTO suppression_list (email, domain, reason, added_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (email) DO UPDATE SET reason = EXCLUDED.reason`,
    [email, domain, reason, addedBy]
  );
  await audit("suppression_added", { actor: addedBy, entityType: "suppression", entityId: email || domain, details: { reason } });
}

// Detects an inbound "unsubscribe" style reply in plain German/English and
// suppresses automatically. Used by the response monitor.
const UNSUB_PATTERNS = [
  /kein interesse/i,
  /nicht (mehr )?kontaktieren/i,
  /bitte l(ö|oe)schen/i,
  /unsubscribe/i,
  /nein danke/i,
  /stop/i,
];

export function looksLikeOptOut(text) {
  return UNSUB_PATTERNS.some((re) => re.test(text || ""));
}
