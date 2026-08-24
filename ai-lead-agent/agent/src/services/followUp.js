import { query } from "../db.js";
import { askClaude, extractJson } from "./claude.js";
import { audit } from "../logger.js";
import { settings } from "../config.js";

const SYSTEM = `Du schreibst eine kurze, freundliche Follow-up-E-Mail auf Deutsch zu einer bereits gesendeten, unbeantworteten Kaltakquise-Mail. Maximal 60 Wörter. Kein Druck, keine Vorwürfe. Hänge den Opt-out-Hinweis unverändert an. Antworte NUR mit JSON: {"subject": string, "body": string}`;

export async function processDueFollowUps(profile) {
  const { rows } = await query(
    `SELECT f.id AS followup_id, f.lead_id, f.message_id, f.attempt_number, l.company_name, l.contact_name, l.contact_email,
            m.subject AS original_subject, m.body AS original_body
     FROM followups f
     JOIN leads l ON l.id = f.lead_id
     JOIN messages m ON m.id = f.message_id
     WHERE f.status = 'pending' AND f.scheduled_at <= now() AND l.status = 'messaged'
     ORDER BY f.scheduled_at ASC LIMIT 25`
  );

  const results = [];
  for (const row of rows) {
    try {
      if (row.attempt_number > settings.maxFollowUps) {
        await query(`UPDATE followups SET status = 'cancelled' WHERE id = $1`, [row.followup_id]);
        continue;
      }

      const prompt = `Ursprüngliche E-Mail an ${row.company_name} (${row.contact_name || "Ansprechpartner"}):
Betreff: ${row.original_subject}
${row.original_body}

Absender-Signatur: ${profile.sender_signature}
Opt-out-Hinweis (wortwörtlich anhängen): ${profile.unsubscribe_text}

Schreibe die Follow-up-Mail (Versuch ${row.attempt_number} von ${settings.maxFollowUps}).`;
      const text = await askClaude({ system: SYSTEM, prompt, maxTokens: 400 });
      const { subject, body } = extractJson(text);

      const inserted = await query(
        `INSERT INTO messages (lead_id, channel, subject, body, language, status, attempt_number)
         VALUES ($1,'email',$2,$3,'de',$4,$5) RETURNING id`,
        [row.lead_id, subject, body, settings.autoSend ? "queued" : "pending_review", row.attempt_number + 1]
      );

      await query(`UPDATE followups SET status = 'sent' WHERE id = $1`, [row.followup_id]);
      await query(
        `INSERT INTO followups (lead_id, message_id, scheduled_at, attempt_number)
         VALUES ($1,$2, now() + ($3 || ' days')::interval, $4)`,
        [row.lead_id, inserted.rows[0].id, String(settings.followUpDelayDays), row.attempt_number + 1]
      );
      await audit("followup_generated", { entityType: "message", entityId: inserted.rows[0].id, details: { leadId: row.lead_id, attempt: row.attempt_number + 1 } });
      results.push({ leadId: row.lead_id, messageId: inserted.rows[0].id });
    } catch (err) {
      await audit("followup_generation_failed", { entityType: "lead", entityId: row.lead_id, details: { error: err.message } });
    }
  }
  return results;
}
