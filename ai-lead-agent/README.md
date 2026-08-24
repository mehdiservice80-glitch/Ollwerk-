# AI Lead Agent

An autonomous B2B lead-generation and outreach system for the German market:
it finds candidate leads on the web, scores them against your ideal customer
profile with Claude, writes a personalized German outreach email, sends it,
watches the inbox for replies, follows up automatically if there's no
response, and keeps a full audit trail — all orchestrated by n8n on a
schedule, running in Docker.

## Architecture

```
                     ┌──────────────┐
   n8n (scheduler) ─▶│    agent     │◀── dashboard (review/approve UI)
   cron workflows     │  (Node API)  │
                     └──────┬───────┘
                            │
              ┌─────────────┼─────────────┐
              ▼             ▼             ▼
          Postgres    Claude API     SMTP / IMAP
        (leads, msgs,  (scoring,      (send, monitor
         audit log)   message gen)     replies)
```

See `docs/ARCHITECTURE.md` for the full data flow and `agent/src/services/`
for the implementation of each stage (discovery → scoring → messaging →
sending → monitoring → follow-up).

## Quickstart (fresh VPS)

```bash
git clone <this repo> && cd ai-lead-agent
cp .env.example .env                                          # fill in real credentials
cp config/business-profile.example.json config/business-profile.json  # describe your offer/ICP
./scripts/deploy.sh
```

`deploy.sh` builds the images, starts the stack, applies the database
schema, and imports+activates the n8n workflows. It's idempotent — re-run it
after every `git pull`.

Then open:
- `http://<vps-ip>:8080` — dashboard (review/approve outreach, see stats)
- `http://<vps-ip>:5678` — n8n (workflow schedules, logs, manual retries)

## What needs to be real before this goes live

The system runs end-to-end with placeholder credentials, but every AI/send
feature no-ops with a clear error until you provide real values in `.env`:

| Variable | Needed for |
|---|---|
| `ANTHROPIC_API_KEY` | lead scoring, message generation, follow-ups |
| `BRAVE_SEARCH_API_KEY` | lead discovery web search |
| `SMTP_*` | sending outreach email |
| `IMAP_*` | monitoring replies |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | notifications |

And `config/business-profile.json` — who you sell to and what you're
selling — has to be written by you; it's business data, not something the
system can invent.

## Compliance

Automated outreach to German businesses is regulated (UWG §7, GDPR). Read
`docs/COMPLIANCE.md` before flipping `AUTO_SEND=true`. By default every
generated message sits in `pending_review` in the dashboard until approved.

## Repository layout

```
agent/            Node.js service: API + all pipeline logic + MCP server
db/schema.sql     Postgres schema (idempotent, safe to re-run)
n8n/workflows/    Scheduled workflow definitions (import via deploy.sh)
dashboard/        Static review/approval UI served by nginx
scripts/          deploy, backup, restore, healthcheck, workflow import
docs/             architecture, deployment, compliance, runbook
config/           business-profile.json (your ICP/offer — not committed with real data)
```
