import { query } from "../db.js";
import { askClaude, extractJson } from "./claude.js";
import { audit } from "../logger.js";
import { isSuppressed } from "./suppression.js";

// Pluggable web search. SEARCH_PROVIDER selects "brave" (default, requires a
// paid-tier Brave Search API key) or "google" (Google Custom Search JSON
// API — genuinely free for the first 100 queries/day, no card required).
// Either path returns the same [{ title, url, snippet }, ...] shape so the
// rest of the pipeline doesn't care which one is active.
async function webSearchBrave(searchQuery, count) {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (!key || key.startsWith("REPLACE_")) {
    throw new Error("BRAVE_SEARCH_API_KEY is not configured — lead discovery needs a real web search API key.");
  }
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(searchQuery)}&count=${count}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "X-Subscription-Token": key },
  });
  if (!res.ok) throw new Error(`Brave Search API error: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return (data.web?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: r.description }));
}

async function webSearchGoogle(searchQuery, count) {
  const key = process.env.GOOGLE_SEARCH_API_KEY;
  const cx = process.env.GOOGLE_SEARCH_ENGINE_ID;
  if (!key || key.startsWith("REPLACE_") || !cx || cx.startsWith("REPLACE_")) {
    throw new Error(
      "GOOGLE_SEARCH_API_KEY / GOOGLE_SEARCH_ENGINE_ID are not configured — lead discovery needs a real web search API key."
    );
  }
  // Google CSE caps a single request at 10 results (num<=10); pagination
  // via `start` isn't needed at our current discovery volume.
  const num = Math.min(count, 10);
  const url = `https://www.googleapis.com/customsearch/v1?key=${key}&cx=${cx}&num=${num}&q=${encodeURIComponent(searchQuery)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Google Custom Search API error: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return (data.items || []).map((r) => ({ title: r.title, url: r.link, snippet: r.snippet }));
}

async function webSearch(searchQuery, count = 10) {
  const provider = (process.env.SEARCH_PROVIDER || "brave").toLowerCase();
  return provider === "google" ? webSearchGoogle(searchQuery, count) : webSearchBrave(searchQuery, count);
}

function buildQueries(profile) {
  const industries = profile.target_industry?.length ? profile.target_industry : ["Unternehmen"];
  const regions = profile.target_region?.length ? profile.target_region : ["Deutschland"];
  const queries = [];
  for (const industry of industries) {
    for (const region of regions) {
      queries.push(`${industry} ${region} Kontakt Impressum`);
    }
  }
  return queries;
}

// Ask Claude to turn noisy search snippets into structured, plausible lead
// records. Explicitly instructed to only use what's in the snippet — no
// fabricated contact details.
async function extractLeadFromResult(result, profile) {
  const system =
    "Du extrahierst Firmenkontaktdaten aus Websuchergebnissen für eine B2B-Lead-Recherche. " +
    "Erfinde NIEMALS Daten. Wenn ein Feld nicht im Text steht, setze es auf null. " +
    "Antworte NUR mit einem JSON-Objekt, keine Erklärung.";
  const prompt = `Zielgruppe: ${profile.target_industry?.join(", ") || "allgemein"} in ${profile.target_region?.join(", ") || "Deutschland"}.

Suchergebnis:
Titel: ${result.title}
URL: ${result.url}
Snippet: ${result.snippet}

Gib ein JSON-Objekt zurück mit genau diesen Feldern:
{"is_relevant_lead": boolean, "company_name": string|null, "industry": string|null, "city": string|null, "contact_name": string|null, "contact_email": string|null, "contact_phone": string|null, "reason": string}`;

  const text = await askClaude({ system, prompt, maxTokens: 400 });
  return extractJson(text);
}

export async function discoverLeads({ maxResultsPerQuery = 10 } = {}, profile) {
  const stats = {
    queries: 0,
    results: 0,
    skipped_already_checked: 0,
    extracted: 0,
    inserted: 0,
    skipped_suppressed: 0,
    skipped_duplicate: 0,
  };
  const queries = buildQueries(profile);

  for (const q of queries) {
    stats.queries++;
    let results;
    try {
      results = await webSearch(q, maxResultsPerQuery);
    } catch (err) {
      await audit("lead_discovery_search_failed", { details: { query: q, error: err.message } });
      continue;
    }
    stats.results += results.length;

    for (const result of results) {
      const { rows: alreadyChecked } = await query(
        `SELECT is_relevant FROM checked_search_results WHERE url = $1`,
        [result.url]
      );
      if (alreadyChecked.length > 0) {
        stats.skipped_already_checked++;
        continue;
      }

      let extracted;
      try {
        extracted = await extractLeadFromResult(result, profile);
      } catch (err) {
        await audit("lead_extraction_failed", { details: { url: result.url, error: err.message } });
        continue;
      }

      await query(
        `INSERT INTO checked_search_results (url, is_relevant) VALUES ($1, $2) ON CONFLICT (url) DO NOTHING`,
        [result.url, extracted.is_relevant_lead]
      );

      if (!extracted.is_relevant_lead) continue;
      stats.extracted++;

      if (extracted.contact_email && (await isSuppressed(extracted.contact_email))) {
        stats.skipped_suppressed++;
        continue;
      }

      const inserted = await query(
        `INSERT INTO leads (company_name, website, industry, city, contact_name, contact_email, contact_phone, source, source_url, raw_data, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'web_search',$8,$9,'researched')
         ON CONFLICT (dedupe_key) WHERE dedupe_key <> '|' DO NOTHING
         RETURNING id`,
        [
          extracted.company_name,
          result.url,
          extracted.industry,
          extracted.city,
          extracted.contact_name,
          extracted.contact_email,
          extracted.contact_phone,
          result.url,
          JSON.stringify({ search_query: q, snippet: result.snippet, extraction_reason: extracted.reason }),
        ]
      );
      if (inserted.rows.length) {
        stats.inserted++;
        await audit("lead_discovered", { entityType: "lead", entityId: inserted.rows[0].id, details: { company_name: extracted.company_name } });
      } else {
        stats.skipped_duplicate++;
      }
    }
  }
  return stats;
}
