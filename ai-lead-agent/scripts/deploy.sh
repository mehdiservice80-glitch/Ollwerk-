#!/usr/bin/env bash
# One-command deploy for a fresh VPS or a redeploy of an existing one.
# Idempotent: safe to re-run after every git pull.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "[deploy] ERROR: .env not found. Copy .env.example to .env and fill in real credentials first." >&2
  exit 1
fi
if [ ! -f config/business-profile.json ]; then
  echo "[deploy] WARNING: config/business-profile.json not found — using the example placeholder profile."
  echo "         Copy config/business-profile.example.json to config/business-profile.json and edit it."
fi

echo "[deploy] building images"
docker compose build

echo "[deploy] starting stack"
docker compose up -d

echo "[deploy] waiting for postgres"
for i in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U "$(grep ^POSTGRES_USER= .env | cut -d= -f2)" > /dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo "[deploy] applying schema (idempotent — safe on redeploys too)"
set -a; source .env; set +a
docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" < db/schema.sql

echo "[deploy] waiting for agent health"
for i in $(seq 1 30); do
  if curl -fsS -m 3 "http://localhost:4000/health" > /dev/null 2>&1; then
    echo "[deploy] agent is healthy"
    break
  fi
  sleep 2
done

echo "[deploy] importing n8n workflows"
sleep 3 # give n8n a moment past its own health check to finish initializing its DB tables
./scripts/import-workflows.sh || echo "[deploy] WARNING: workflow import failed — import n8n/workflows/*.json manually via the n8n UI"

echo "[deploy] done. Services:"
docker compose ps
echo ""
echo "  n8n:       http://localhost:5678  (import n8n/workflows/*.json and activate them)"
echo "  dashboard: http://localhost:8080"
echo "  agent API: http://localhost:4000"
