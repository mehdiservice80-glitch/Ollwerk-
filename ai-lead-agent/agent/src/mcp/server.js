#!/usr/bin/env node
// MCP server exposing the lead agent as tools Claude Code / Claude Desktop
// can call directly. Run standalone (uses the same .env as the agent
// service) — register it in your MCP client config, e.g.:
//
//   { "mcpServers": { "ai-lead-agent": { "command": "node",
//       "args": ["/path/to/ai-lead-agent/agent/src/mcp/server.js"],
//       "env": { "POSTGRES_HOST": "localhost", ... } } } }
import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { query } from "../db.js";
import { loadBusinessProfile } from "../config.js";
import { scoreLead } from "../services/leadScoring.js";
import { generateMessage } from "../services/messageGenerator.js";
import { addToSuppressionList } from "../services/suppression.js";

const server = new McpServer({ name: "ai-lead-agent", version: "1.0.0" });

server.registerTool(
  "get_stats",
  { description: "Get pipeline stats: lead counts by status, message counts, replies, recent job runs." },
  async () => {
    const [leads, byStatus, messages] = await Promise.all([
      query(`SELECT count(*) FROM leads`),
      query(`SELECT status, count(*) FROM leads GROUP BY status`),
      query(`SELECT status, count(*) FROM messages GROUP BY status`),
    ]);
    const text = JSON.stringify(
      { total_leads: Number(leads.rows[0].count), leads_by_status: byStatus.rows, messages_by_status: messages.rows },
      null,
      2
    );
    return { content: [{ type: "text", text }] };
  }
);

server.registerTool(
  "list_leads",
  {
    description: "List recent leads, optionally filtered by status (new, researched, qualified, disqualified, messaged, replied, suppressed).",
    inputSchema: { status: z.string().optional(), limit: z.number().max(100).default(20) },
  },
  async ({ status, limit }) => {
    const { rows } = status
      ? await query(`SELECT id, company_name, industry, city, contact_email, status FROM leads WHERE status=$1 ORDER BY created_at DESC LIMIT $2`, [status, limit])
      : await query(`SELECT id, company_name, industry, city, contact_email, status FROM leads ORDER BY created_at DESC LIMIT $1`, [limit]);
    return { content: [{ type: "text", text: JSON.stringify(rows, null, 2) }] };
  }
);

server.registerTool(
  "score_lead",
  { description: "Score a lead against the configured business profile / ICP.", inputSchema: { leadId: z.string() } },
  async ({ leadId }) => {
    const result = await scoreLead(leadId, loadBusinessProfile());
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

server.registerTool(
  "generate_message",
  { description: "Generate a German outreach email draft for a qualified lead (goes to pending_review, not sent).", inputSchema: { leadId: z.string() } },
  async ({ leadId }) => {
    const result = await generateMessage(leadId, loadBusinessProfile());
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

server.registerTool(
  "add_suppression",
  {
    description: "Add an email or domain to the do-not-contact suppression list.",
    inputSchema: { email: z.string().optional(), domain: z.string().optional(), reason: z.string().default("manual") },
  },
  async ({ email, domain, reason }) => {
    await addToSuppressionList({ email, domain, reason, addedBy: "mcp" });
    return { content: [{ type: "text", text: "ok" }] };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
