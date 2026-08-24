# Architecture

## Components

- **postgres** — single source of truth. `leads`, `lead_scores`, `messages`,
  `interactions`, `followups`, `suppression_list`, `audit_log`,
  `notifications_log`, `job_runs`. See `db/schema.sql` for the full DDL.
- **agent** (Node.js/Express, `agent/src/index.js`) — owns all business
  logic. n8n and the dashboard both talk to it over HTTP; it never talks
  back to n8n. This keeps the actual pipeline logic testable and reusable
  outside of n8n (e.g. from the MCP server) instead of living inside
  n8n Function nodes.
- **n8n** — pure scheduler. Each workflow in `n8n/workflows/` is a Schedule
  Trigger plus one HTTP Request node calling one `agent` job endpoint. All
  retry/error-handling logic lives in the agent (`jobRunner.js`), not in
  n8n, so the workflows stay trivial to read and re-import.
- **dashboard** — static page + nginx reverse proxy. The proxy injects the
  shared `AGENT_API_KEY` server-side (see `dashboard/default.conf.template`)
  so the browser never holds a credential that can send email.
- **MCP server** (`agent/src/mcp/server.js`) — exposes the same
  pipeline as tools (`score_lead`, `generate_message`, `list_leads`, ...) to
  Claude Code / Claude Desktop, for ad-hoc inspection or manual runs outside
  the schedule.

## Lead lifecycle (`leads.status`)

```
new → researched → (scored) → qualified ──→ messaged ──→ replied
                             └→ disqualified              ├→ suppressed (opt-out detected)
                                                            └→ (follow-up loop, max N attempts)
```

Every transition is written to `audit_log` via `logger.js#audit()`.

## Pipeline stages and their agent endpoints

| Stage | Endpoint | Service |
|---|---|---|
| 1. Discover leads (web search + Claude extraction) | `POST /jobs/discover-leads` | `services/webResearch.js` |
| 2. Score leads against ICP | `POST /jobs/score-leads` | `services/leadScoring.js` |
| 3. Generate German outreach email | `POST /jobs/generate-messages` | `services/messageGenerator.js` |
| 4. Send outbox (respects `AUTO_SEND` + daily cap) | `POST /jobs/send-outbox` | `services/emailSender.js` |
| 5. Monitor inbox for replies / opt-outs | `POST /jobs/check-responses` | `services/responseMonitor.js` |
| 6. Generate + queue follow-ups | `POST /jobs/process-followups` | `services/followUp.js` |

Every one of these is wrapped by `services/jobRunner.js`, which:
- records a `job_runs` row (running → success/failed, with stats or error),
- sends a Telegram/email alert on failure (`services/notifications.js`),
- and is designed to be safely re-invoked — each stage only picks up rows
  in the state it expects (`WHERE status = '...'`), so a re-run after a
  partial failure just picks up where it left off instead of duplicating
  work.

## Safety mechanisms

- **Deduplication**: `leads.dedupe_key` is a generated column
  (`lower(email)||'|'||lower(website)`) with a unique index — duplicate
  discovery of the same company is a no-op insert, not a duplicate row.
- **Suppression list**: checked before insert (discovery) and before send
  (`emailSender.js`); an inbound reply matching an opt-out phrase
  (`services/suppression.js#looksLikeOptOut`) adds the sender automatically.
- **Rate limiting**: `MAX_EMAILS_PER_DAY` enforced in `processOutbox()`.
- **Human-in-the-loop by default**: `AUTO_SEND=false` means every generated
  message needs dashboard approval before `send-outbox` will touch it. See
  `docs/COMPLIANCE.md`.

## Known limitations

- **`mailparser`'s `linkify-it` dependency** (used to auto-link URLs while
  parsing inbound mail) has an unpatched quadratic-complexity DoS
  (GHSA-v245-v573-v5vm) in the version range compatible with mailparser's
  CJS `require`. Since inbound mail is untrusted by definition (anyone can
  email the monitored inbox), `responseMonitor.js` bounds this instead of
  ignoring it: a 2 MB parse size cap and a 10s timeout per message
  (`parseWithGuards`), so one hostile message fails and gets skipped rather
  than hanging the whole `check-responses` job. Re-evaluate this when
  mailparser ships a release compatible with a patched `linkify-it` (`npm
  audit` will go quiet on that package once it does — currently no
  compatible combination exists).
