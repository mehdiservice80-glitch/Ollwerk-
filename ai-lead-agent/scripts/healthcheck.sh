#!/usr/bin/env bash
# Standalone health check for external monitoring (cron + alert, uptime
# pingers, etc). Exits non-zero and prints a reason if anything is down —
# safe to wire into a monitoring system independent of n8n's own health
# workflow (n8n/workflows/07-health-check.json).
set -euo pipefail
cd "$(dirname "$0")/.."

FAIL=0

check() {
  local name="$1" url="$2"
  if curl -fsS -m 5 "$url" > /dev/null 2>&1; then
    echo "[ok] $name"
  else
    echo "[FAIL] $name ($url)"
    FAIL=1
  fi
}

check "agent"      "http://localhost:4000/health"
check "n8n"         "http://localhost:5678/healthz"
check "dashboard"   "http://localhost:8080/"

if [ "$FAIL" -ne 0 ]; then
  echo "[healthcheck] one or more services are down"
  exit 1
fi
echo "[healthcheck] all services healthy"
