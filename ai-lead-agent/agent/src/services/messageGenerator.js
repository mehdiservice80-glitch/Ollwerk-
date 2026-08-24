import { query } from "../db.js";
import { askClaude, extractJson } from "./claude.js";
import { audit } from "../logger.js";

const SYSTEM = `Du schreibst kurze, professionelle B2B-Kaltakquise-E-Mails auf Deutsch. Regeln:
- Maximal 120 Wörter im Fließtext.
- Konkreter Bezug zum Empfänger, keine generischen Floskeln.
- Eine klare Handlungsaufforderung.
- Kein übertriebenes Marketing-Deutsch, kein Ausrufezeichen-Spam.
- Füge am Ende IMMER den gegebenen Opt-out-Hinweis unverändert an.
Antworte NUR mit JSON: {"subject": string, "body": string}`;

function buildPrompt(lead, score, profile) {
  return `Absender:
- Name: ${profile.sender_name} (${profile.sender_role})
- Firma: ${profile.company_name}
- Angebot: ${profile.product_description}
- Nutzenversprechen: ${profile.value_proposition}
- Tonalität: ${profile.tone}
- Call-to-Action: ${profile.call_to_action}
- Signatur: ${profile.sender_signature}
- Opt-out-Hinweis (wortwörtlich anhängen): ${profile.unsubscribe_text}

Empfänger (Lead):
- Firma: ${lead.company_name}
- Branche: ${lead.industry || "unbekannt"}
- Ort: ${lead.city || "unbekannt"}
- Ansprechpartner: ${lead.contact_name || "Sehr geehrte Damen und Herren"}
- Warum dieser Lead relevant ist: ${score?.reasoning || "passt zum Idealkundenprofil"}

Schreibe die E-Mail.`;
}

export async function generateMessage(leadId, profile) {
  const { rows } = await query(`SELECT * FROM leads WHERE id = $1`, [leadId]);
  const lead = rows[0];
  if (!lead) throw new Error(`Lead ${leadId} not found`);
  if (!lead.contact_email) throw new Error(`Lead ${leadId} has no contact_email`);

  const { rows: scoreRows } = await query(
    `SELECT * FROM lead_scores WHERE lead_id = $1 ORDER BY scored_at DESC LIMIT 1`,
    [leadId]
  );
  const score = scoreRows[0];

  const text = await askClaude({ system: SYSTEM, prompt: buildPrompt(lead, score, profile), maxTokens: 700 });
  const { subject, body } = extractJson(text);

  const { rows: existing } = await query(`SELECT count(*) FROM messages WHERE lead_id = $1`, [leadId]);
  const attemptNumber = Number(existing[0].count) + 1;

  const inserted = await query(
    `INSERT INTO messages (lead_id, channel, subject, body, language, status, attempt_number)
     VALUES ($1,'email',$2,$3,'de','pending_review',$4) RETURNING id`,
    [leadId, subject, body, attemptNumber]
  );
  await query(`UPDATE leads SET status = 'messaged', updated_at = now() WHERE id = $1`, [leadId]);
  await audit("message_generated", { entityType: "message", entityId: inserted.rows[0].id, details: { leadId, subject } });

  return { messageId: inserted.rows[0].id, subject, body };
}

export async function generateMessagesForQualifiedLeads(profile, limit = 25) {
  const { rows } = await query(
    `SELECT id FROM leads WHERE status = 'qualified' AND contact_email IS NOT NULL ORDER BY created_at ASC LIMIT $1`,
    [limit]
  );
  const results = [];
  for (const row of rows) {
    try {
      results.push(await generateMessage(row.id, profile));
    } catch (err) {
      await audit("message_generation_failed", { entityType: "lead", entityId: row.id, details: { error: err.message } });
    }
  }
  return results;
}
