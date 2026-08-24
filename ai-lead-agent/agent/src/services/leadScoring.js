import { query } from "../db.js";
import { askClaude, extractJson } from "./claude.js";
import { audit } from "../logger.js";

const SYSTEM = `Du bist ein B2B-Sales-Analyst. Du bewertest eingehende Leads danach, wie gut sie zum Idealkundenprofil (ICP) passen. Antworte NUR mit einem JSON-Objekt: {"score": 0-100, "reasoning": string, "criteria": {"industry_fit": 0-10, "size_fit": 0-10, "signal_strength": 0-10, "contactability": 0-10}}.`;

function buildPrompt(lead, profile) {
  return `Idealkundenprofil:
- Produkt: ${profile.product_description}
- Zielbranche: ${profile.target_industry?.join(", ")}
- Zielregion: ${profile.target_region?.join(", ")}
- Zielgröße: ${profile.target_company_size}
- Signale für Kaufbereitschaft: ${profile.ideal_customer_signals?.join("; ")}

Lead:
- Firma: ${lead.company_name}
- Branche: ${lead.industry || "unbekannt"}
- Ort: ${lead.city || "unbekannt"}
- Ansprechpartner: ${lead.contact_name || "unbekannt"}
- Kontakt vorhanden: ${lead.contact_email ? "ja" : "nein"}
- Quelle/Kontext: ${JSON.stringify(lead.raw_data || {})}

Bewerte diesen Lead.`;
}

export async function scoreLead(leadId, profile) {
  const { rows } = await query(`SELECT * FROM leads WHERE id = $1`, [leadId]);
  const lead = rows[0];
  if (!lead) throw new Error(`Lead ${leadId} not found`);

  const text = await askClaude({ system: SYSTEM, prompt: buildPrompt(lead, profile), maxTokens: 500 });
  const result = extractJson(text);

  await query(
    `INSERT INTO lead_scores (lead_id, score, reasoning, criteria, model) VALUES ($1,$2,$3,$4,$5)`,
    [leadId, result.score, result.reasoning, JSON.stringify(result.criteria || {}), process.env.ANTHROPIC_MODEL || "claude-sonnet-5"]
  );

  const newStatus = result.score >= 40 ? "qualified" : "disqualified";
  await query(`UPDATE leads SET status = $1, updated_at = now() WHERE id = $2`, [newStatus, leadId]);
  await audit("lead_scored", { entityType: "lead", entityId: leadId, details: { score: result.score, status: newStatus } });

  return { leadId, ...result, status: newStatus };
}

export async function scoreUnscoredLeads(profile, limit = 25) {
  const { rows } = await query(`SELECT id FROM leads WHERE status = 'researched' ORDER BY created_at ASC LIMIT $1`, [limit]);
  const results = [];
  for (const row of rows) {
    try {
      results.push(await scoreLead(row.id, profile));
    } catch (err) {
      await audit("lead_scoring_failed", { entityType: "lead", entityId: row.id, details: { error: err.message } });
    }
  }
  return results;
}
