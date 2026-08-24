import "dotenv/config";
import express from "express";
import { pool, query } from "./db.js";
import { logger } from "./logger.js";
import { loadBusinessProfile, settings } from "./config.js";
import { discoverLeads } from "./services/webResearch.js";
import { scoreUnscoredLeads } from "./services/leadScoring.js";
import { generateMessagesForQualifiedLeads } from "./services/messageGenerator.js";
import { processOutbox, approveMessage, rejectMessage } from "./services/emailSender.js";
import { checkResponses } from "./services/responseMonitor.js";
import { processDueFollowUps } from "./services/followUp.js";
import { addToSuppressionList } from "./services/suppression.js";
import { runJob } from "./services/jobRunner.js";

const app = express();
app.use(express.json());

// n8n and the dashboard both call this API — a shared secret keeps it from
// being an open relay for sending email if the container is ever exposed.
function requireApiKey(req, res, next) {
  if (!settings.agentApiKey) return next(); // no key configured (local/dev) -> open
  const key = req.header("x-api-key");
  if (key !== settings.agentApiKey) return res.status(401).json({ error: "unauthorized" });
  next();
}

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", time: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: "error", error: err.message });
  }
});

app.use(requireApiKey);

app.get("/stats", async (req, res) => {
  const [leads, byStatus, messages, replies, recentJobs] = await Promise.all([
    query(`SELECT count(*) FROM leads`),
    query(`SELECT status, count(*) FROM leads GROUP BY status`),
    query(`SELECT status, count(*) FROM messages GROUP BY status`),
    query(`SELECT count(*) FROM interactions WHERE direction = 'inbound'`),
    query(`SELECT job_name, status, started_at, finished_at, error FROM job_runs ORDER BY started_at DESC LIMIT 20`),
  ]);
  res.json({
    total_leads: Number(leads.rows[0].count),
    leads_by_status: byStatus.rows,
    messages_by_status: messages.rows,
    total_replies: Number(replies.rows[0].count),
    recent_jobs: recentJobs.rows,
  });
});

app.get("/leads", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { rows } = await query(`SELECT * FROM leads ORDER BY created_at DESC LIMIT $1`, [limit]);
  res.json(rows);
});

app.get("/messages", async (req, res) => {
  const status = req.query.status;
  const { rows } = status
    ? await query(`SELECT * FROM messages WHERE status = $1 ORDER BY generated_at DESC LIMIT 100`, [status])
    : await query(`SELECT * FROM messages ORDER BY generated_at DESC LIMIT 100`);
  res.json(rows);
});

app.post("/messages/:id/approve", async (req, res) => {
  await approveMessage(req.params.id);
  res.json({ ok: true });
});

app.post("/messages/:id/reject", async (req, res) => {
  await rejectMessage(req.params.id, req.body?.reason);
  res.json({ ok: true });
});

app.post("/suppression", async (req, res) => {
  try {
    await addToSuppressionList({ ...req.body, addedBy: req.body?.addedBy || "api" });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ── Pipeline endpoints — these are what the n8n workflows call on a schedule. ──

app.post("/jobs/discover-leads", async (req, res) => {
  const profile = loadBusinessProfile();
  const result = await runJob("discover-leads", () => discoverLeads(req.body || {}, profile));
  res.status(result.ok ? 200 : 500).json(result);
});

app.post("/jobs/score-leads", async (req, res) => {
  const profile = loadBusinessProfile();
  const result = await runJob("score-leads", () => scoreUnscoredLeads(profile, req.body?.limit));
  res.status(result.ok ? 200 : 500).json(result);
});

app.post("/jobs/generate-messages", async (req, res) => {
  const profile = loadBusinessProfile();
  const result = await runJob("generate-messages", () => generateMessagesForQualifiedLeads(profile, req.body?.limit));
  res.status(result.ok ? 200 : 500).json(result);
});

app.post("/jobs/send-outbox", async (req, res) => {
  const result = await runJob("send-outbox", () => processOutbox());
  res.status(result.ok ? 200 : 500).json(result);
});

app.post("/jobs/check-responses", async (req, res) => {
  const result = await runJob("check-responses", () => checkResponses(req.body || {}));
  res.status(result.ok ? 200 : 500).json(result);
});

app.post("/jobs/process-followups", async (req, res) => {
  const profile = loadBusinessProfile();
  const result = await runJob("process-followups", () => processDueFollowUps(profile));
  res.status(result.ok ? 200 : 500).json(result);
});

app.use((err, req, res, next) => {
  logger.error("unhandled_api_error", { error: err.message, stack: err.stack, path: req.path });
  res.status(500).json({ error: "internal_error" });
});

const port = process.env.AGENT_PORT || 4000;
app.listen(port, () => logger.info("agent_started", { port, autoSend: settings.autoSend }));
