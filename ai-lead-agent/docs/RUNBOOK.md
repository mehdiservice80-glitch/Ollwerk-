# Runbook

## Daily operation

Nothing to do by default — n8n runs the six pipeline workflows on schedule.
Your one recurring task under the default (`AUTO_SEND=false`) config is:
open the dashboard, review `pending_review` messages, approve or reject.

## Common situations

### "Nothing is happening / no leads showing up"

1. `curl http://<vps>:4000/health` — agent up?
2. Dashboard → "Letzte Jobs" (recent jobs) — is `discover-leads` running
   and succeeding? If it's failing, the error is in `job_runs.error`
   (`docker compose exec postgres psql -U <user> -d <db> -c "select job_name,status,error from job_runs order by started_at desc limit 10;"`).
3. Most common cause: `BRAVE_SEARCH_API_KEY` or `ANTHROPIC_API_KEY` still a
   placeholder in `.env` — the job fails fast with a clear error message
   rather than silently doing nothing.

### "Messages stuck in pending_review and never sending"

Expected under the default `AUTO_SEND=false` — approve them in the
dashboard, or set `AUTO_SEND=true` in `.env` + `docker compose up -d agent`
once you've read `docs/COMPLIANCE.md` and decided you want fully autonomous
sending above `AUTO_SEND_MIN_SCORE`.

### "A lead should never be contacted again"

`POST /suppression {"email": "..."}` (via the agent API, or add a small
form to the dashboard) — takes effect immediately for both future discovery
and any queued sends.

### "n8n workflow got out of sync with the JSON in the repo"

The JSON files are the source of truth. Re-run
`./scripts/import-workflows.sh` to re-import and re-activate them from disk
(it upserts by the workflow's own `id` field, so hand-edits made in the n8n
UI will be overwritten — make changes in the JSON + regenerate via
`scripts/generate-n8n-workflows.mjs` instead, or accept that UI edits are
temporary).

### "A job is failing repeatedly"

`jobRunner.js` already sends a Telegram/email alert on every failure. Check
`docker compose logs agent --tail 100` for the stack trace, fix the root
cause (usually a config/credential issue), and either wait for the next
scheduled run or trigger manually:

```bash
curl -X POST http://localhost:4000/jobs/discover-leads -H "x-api-key: $AGENT_API_KEY"
```

(swap the endpoint for whichever job failed — see `docs/ARCHITECTURE.md`
for the full list).

### "I need to roll back a bad deploy"

```bash
git log --oneline -5        # find the last good commit
git checkout <commit> -- .  # or git revert
./scripts/deploy.sh
```

The schema is additive/idempotent by design — rolling back application code
without rolling back the schema is safe.

### Disaster recovery

```bash
./scripts/restore.sh backups/leadagent-<timestamp>.sql.gz
docker compose restart agent n8n
```
