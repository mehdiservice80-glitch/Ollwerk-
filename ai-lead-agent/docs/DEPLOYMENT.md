# Deployment

## Requirements

A Linux VPS with Docker Engine + Compose v2. Nothing else — postgres, n8n,
the agent, and the dashboard all run in containers.

```bash
curl -fsSL https://get.docker.com | sh   # if Docker isn't installed yet
```

## First deploy

```bash
git clone <this repo> /opt/ai-lead-agent
cd /opt/ai-lead-agent

cp .env.example .env
# edit .env: at minimum set strong POSTGRES_PASSWORD, N8N_BASIC_AUTH_PASSWORD,
# N8N_ENCRYPTION_KEY, AGENT_API_KEY, and the real ANTHROPIC_API_KEY /
# BRAVE_SEARCH_API_KEY / SMTP_* / IMAP_* / TELEGRAM_* values you have.

cp config/business-profile.example.json config/business-profile.json
# edit config/business-profile.json: your real offer, ICP, sender identity.

./scripts/deploy.sh
```

`deploy.sh` is idempotent: build → up -d → wait for postgres → apply
`db/schema.sql` (safe to re-run, every statement is `IF NOT EXISTS`) → wait
for the agent health check → import+activate the n8n workflows.

## Surviving a reboot

`docker-compose.yml` sets `restart: unless-stopped` on every service, which
covers a Docker daemon restart. For a full VPS reboot, also enable Docker
itself and (optionally) the systemd unit in `deploy/`:

```bash
systemctl enable docker
cp deploy/ai-lead-agent.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable ai-lead-agent.service
```

Verify: `sudo reboot`, wait, then `docker compose ps` should show every
service `Up (healthy)` without you touching anything.

## Updating

```bash
cd /opt/ai-lead-agent
git pull
./scripts/deploy.sh   # rebuilds changed images, re-applies schema, re-imports workflows
```

## Backups

```bash
crontab -e
# add:
0 3 * * * cd /opt/ai-lead-agent && ./scripts/backup.sh >> /var/log/ai-lead-agent-backup.log 2>&1
```

Dumps go to `./backups/leadagent-<timestamp>.sql.gz` (a named Docker volume
— back that volume up externally too, e.g. with `rsync` to off-box storage).
Restore with `./scripts/restore.sh backups/<file>.sql.gz` (destructive,
prompts for confirmation).

## Monitoring

- `./scripts/healthcheck.sh` — run it from cron + an alerting wrapper (or
  point an uptime service like UptimeRobot at `http://<vps>:4000/health`).
- n8n workflow `07 - Health Check` (`n8n/workflows/07-health-check.json`)
  pings the agent every 5 minutes from inside the stack.
- Any pipeline job failure triggers a Telegram/email alert automatically
  (`services/jobRunner.js` → `services/notifications.js`) — no separate
  monitoring setup needed for that.

## What "tested" means here

This stack was actually built and run end-to-end (not just written) as part
of putting it together: `docker compose up` with placeholder credentials,
schema applied, all four services healthy, the full
review → approve → send pipeline exercised through the dashboard down to a
clean "SMTP not configured" failure at exactly the right point, suppression
and deduplication verified against real rows, and all 7 n8n workflows
imported, published, and confirmed live (one was pointed at a 30s test
schedule and actually fired an authenticated call into the agent, which is
how the env-var bug below was caught rather than assumed fixed). That
exercise caught three real bugs, now fixed:

- n8n's CLI always imports workflows as inactive and its old bulk-activate
  flag is gone — `scripts/import-workflows.sh` now publishes each workflow
  by id and restarts n8n, which is required for a newly-published schedule
  to actually start firing.
- n8n blocks `$env` access in expressions by default, which would have
  silently dropped the `x-api-key` header on every agent call. Fixed via
  `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` in `docker-compose.yml` (safe here
  since this n8n instance only ever runs the workflows this repo ships).
- `scripts/backup.sh`/`deploy.sh` `source .env` breaks on any unquoted value
  containing a space — fixed in `.env.example`; keep values with spaces
  quoted if you add more.

## Restricted-network hosts

If your VPS can't reach Docker Hub or `docker.n8n.io` directly (corporate
proxy, sanctioned country, etc.), set `NODE_IMAGE` / `NGINX_IMAGE` /
`POSTGRES_IMAGE` / `N8N_IMAGE` in `.env` to a mirror you have access to
(e.g. `mirror.gcr.io/...`) — see the commented-out examples in
`.env.example`. This is what was used to validate the stack in this
project's own build sandbox, which sits behind exactly this kind of policy.

## Ports

| Port | Service |
|---|---|
| 4000 | agent API (put behind a firewall / VPN — it's internal) |
| 5678 | n8n UI (basic-auth protected; consider putting behind a reverse proxy with TLS) |
| 8080 | dashboard |

None of these have TLS termination built in. For a public-facing VPS, put
nginx/Caddy/Traefik with a real certificate in front of 5678 and 8080, and
don't expose 4000 publicly at all.
