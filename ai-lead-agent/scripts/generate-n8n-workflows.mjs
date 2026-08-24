// Regenerates the n8n workflow JSON exports in n8n/workflows/.
// Run with: node scripts/generate-n8n-workflows.mjs
import fs from "fs";
import path from "path";
import crypto from "crypto";

const OUT_DIR = new URL("../n8n/workflows/", import.meta.url);
fs.mkdirSync(OUT_DIR, { recursive: true });

function uuid() {
  return crypto.randomUUID();
}

function scheduleTrigger(intervalField, intervalValue, position = [240, 300]) {
  return {
    parameters: { rule: { interval: [{ field: intervalField, [`${intervalField}Interval`]: intervalValue }] } },
    id: uuid(),
    name: "Schedule Trigger",
    type: "n8n-nodes-base.scheduleTrigger",
    typeVersion: 1.2,
    position,
  };
}

function httpCall(name, url, position, method = "POST", body = undefined) {
  return {
    parameters: {
      method,
      url,
      sendHeaders: true,
      headerParameters: { parameters: [{ name: "x-api-key", value: "={{$env.AGENT_API_KEY}}" }, { name: "Content-Type", value: "application/json" }] },
      sendBody: body !== undefined,
      ...(body !== undefined ? { jsonBody: JSON.stringify(body), specifyBody: "json" } : {}),
      options: {},
    },
    id: uuid(),
    name,
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    position,
  };
}

function ifFailedNotify(name, position) {
  // n8n "Error Trigger"-style linear flow keeps this simple: the HTTP node's
  // own retry/continue-on-fail settings + the agent's own notify() on job
  // failure (see jobRunner.js) cover alerting, so workflows stay linear.
  return null;
}

function buildWorkflow({ name, trigger, calls }) {
  const nodes = [trigger, ...calls];
  const connections = {};
  for (let i = 0; i < nodes.length - 1; i++) {
    connections[nodes[i].name] = { main: [[{ node: nodes[i + 1].name, type: "main", index: 0 }]] };
  }
  return {
    name,
    nodes,
    connections,
    active: true,
    settings: { executionOrder: "v1" },
    id: uuid(),
  };
}

const workflows = [
  {
    file: "01-lead-discovery.json",
    workflow: buildWorkflow({
      name: "01 - Lead Discovery",
      trigger: scheduleTrigger("hours", 6),
      calls: [httpCall("Discover Leads", "http://agent:4000/jobs/discover-leads", [460, 300])],
    }),
  },
  {
    file: "02-lead-scoring.json",
    workflow: buildWorkflow({
      name: "02 - Lead Scoring",
      trigger: scheduleTrigger("hours", 2),
      calls: [httpCall("Score Leads", "http://agent:4000/jobs/score-leads", [460, 300])],
    }),
  },
  {
    file: "03-message-generation.json",
    workflow: buildWorkflow({
      name: "03 - Message Generation",
      trigger: scheduleTrigger("hours", 2),
      calls: [httpCall("Generate Messages", "http://agent:4000/jobs/generate-messages", [460, 300])],
    }),
  },
  {
    file: "04-email-sending.json",
    workflow: buildWorkflow({
      name: "04 - Email Sending (Outbox)",
      trigger: scheduleTrigger("hours", 1),
      calls: [httpCall("Send Outbox", "http://agent:4000/jobs/send-outbox", [460, 300])],
    }),
  },
  {
    file: "05-response-monitoring.json",
    workflow: buildWorkflow({
      name: "05 - Response Monitoring",
      trigger: scheduleTrigger("minutes", 15),
      calls: [httpCall("Check Responses", "http://agent:4000/jobs/check-responses", [460, 300])],
    }),
  },
  {
    file: "06-follow-up-scheduler.json",
    workflow: buildWorkflow({
      name: "06 - Follow-up Scheduler",
      trigger: scheduleTrigger("hours", 4),
      calls: [httpCall("Process Follow-ups", "http://agent:4000/jobs/process-followups", [460, 300])],
    }),
  },
  {
    file: "07-health-check.json",
    workflow: buildWorkflow({
      name: "07 - Health Check",
      trigger: scheduleTrigger("minutes", 5),
      calls: [httpCall("Check Agent Health", "http://agent:4000/health", [460, 300], "GET")],
    }),
  },
];
// Note: backups are a host-level pg_dump cron job (scripts/backup.sh), not
// an n8n workflow — see docs/DEPLOYMENT.md.

for (const { file, workflow } of workflows) {
  fs.writeFileSync(new URL(file, OUT_DIR), JSON.stringify(workflow, null, 2) + "\n");
  console.log("wrote", file);
}
