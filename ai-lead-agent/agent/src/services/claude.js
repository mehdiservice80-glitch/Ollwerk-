import Anthropic from "@anthropic-ai/sdk";
import { query } from "../db.js";
import { audit } from "../logger.js";

// LLM_PROVIDER selects the backing model: "anthropic" (default) or "gemini".
// Both paths expose the same askClaude()/extractJson() interface so the rest
// of the pipeline (leadScoring.js, messageGenerator.js, followUp.js, the MCP
// server) doesn't need to know which provider is active.
const PROVIDER = (process.env.LLM_PROVIDER || "anthropic").toLowerCase();

// Best-effort $/million-token rates for cost estimation only — not pulled
// live from either provider, so re-check against their pricing pages if
// this ever needs to be exact. Gemini's rate is applied to
// (candidatesTokenCount + thoughtsTokenCount) since "thinking" tokens are
// billed as output too.
const PRICING_PER_MILLION_USD = {
  anthropic: { input: 2, output: 10 },
  gemini: { input: 0.75, output: 3.75 },
};

async function currentMonthSpendUsd() {
  const { rows } = await query(
    `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS total FROM llm_usage_log WHERE created_at >= date_trunc('month', now())`
  );
  return Number(rows[0].total);
}

async function enforceSpendCap() {
  const capRaw = process.env.MAX_MONTHLY_LLM_SPEND_USD;
  if (!capRaw) return; // no cap configured -> unlimited
  const cap = Number(capRaw);
  if (!Number.isFinite(cap)) return;

  const spent = await currentMonthSpendUsd();
  if (spent >= cap) {
    await audit("llm_spend_cap_reached", { details: { cap_usd: cap, spent_usd: spent, provider: PROVIDER } });
    throw new Error(
      `Monthly LLM spend cap reached: $${spent.toFixed(4)} spent of $${cap} allowed (MAX_MONTHLY_LLM_SPEND_USD). ` +
        `Refusing further AI calls until next calendar month or the cap is raised in .env.`
    );
  }
}

async function logUsage({ provider, model, inputTokens, outputTokens }) {
  const rate = PRICING_PER_MILLION_USD[provider] || PRICING_PER_MILLION_USD.anthropic;
  const cost = (inputTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
  await query(
    `INSERT INTO llm_usage_log (provider, model, input_tokens, output_tokens, estimated_cost_usd) VALUES ($1,$2,$3,$4,$5)`,
    [provider, model, inputTokens, outputTokens, cost]
  );
}

let anthropicClient = null;

function getAnthropicClient() {
  if (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY.startsWith("REPLACE_")) {
    throw new Error("ANTHROPIC_API_KEY is not configured — set a real key in .env before using AI features.");
  }
  if (!anthropicClient) anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return anthropicClient;
}

async function askAnthropic({ system, prompt, maxTokens, retries }) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await getAnthropicClient().messages.create({
        model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: prompt }],
      });
      await logUsage({
        provider: "anthropic",
        model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
        inputTokens: res.usage?.input_tokens || 0,
        outputTokens: res.usage?.output_tokens || 0,
      });
      return res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    } catch (err) {
      lastErr = err;
      const retryable = err.status === 429 || (err.status >= 500 && err.status < 600);
      if (!retryable || attempt === retries) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastErr;
}

async function askGemini({ system, prompt, maxTokens, retries }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key.startsWith("REPLACE_")) {
    throw new Error("GEMINI_API_KEY is not configured — set a real key in .env before using AI features.");
  }
  const model = process.env.GEMINI_MODEL || "gemini-3.6-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;

  // gemini-3.6-flash always spends some of its output-token budget on internal
  // "thinking" before the final answer (thinkingBudget can't be set to 0 for
  // this model — the API rejects it) and that spend counts against
  // maxOutputTokens. Without headroom, prompts easily hit MAX_TOKENS mid-thought
  // and return no answer text at all. Reserve a fixed thinking budget on top of
  // the caller's requested output size instead of eating into it.
  const THINKING_BUDGET = 1024;

  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          systemInstruction: { parts: [{ text: system }] },
          generationConfig: {
            maxOutputTokens: maxTokens + THINKING_BUDGET,
            thinkingConfig: { thinkingBudget: THINKING_BUDGET },
          },
        }),
      });
      if (!res.ok) {
        const err = new Error(`Gemini API error: ${res.status} ${await res.text()}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const parts = data.candidates?.[0]?.content?.parts || [];
      const usage = data.usageMetadata || {};
      await logUsage({
        provider: "gemini",
        model,
        inputTokens: usage.promptTokenCount || 0,
        outputTokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
      });
      return parts.map((p) => p.text || "").join("");
    } catch (err) {
      lastErr = err;
      const retryable = err.status === 429 || (err.status >= 500 && err.status < 600);
      if (!retryable || attempt === retries) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastErr;
}

// Simple retry wrapper — transient 429/5xx from the API shouldn't kill a job run.
export async function askClaude({ system, prompt, maxTokens = 1024, retries = 3 }) {
  await enforceSpendCap();
  const ask = PROVIDER === "gemini" ? askGemini : askAnthropic;
  return ask({ system, prompt, maxTokens, retries });
}

// Name of the model actually backing askClaude(), for audit/DB records —
// avoids hardcoding "claude-sonnet-5" into logs when LLM_PROVIDER=gemini.
export function currentModel() {
  return PROVIDER === "gemini"
    ? process.env.GEMINI_MODEL || "gemini-3.6-flash"
    : process.env.ANTHROPIC_MODEL || "claude-sonnet-5";
}

export function extractJson(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("No JSON object found in model response");
  return JSON.parse(match[0]);
}
