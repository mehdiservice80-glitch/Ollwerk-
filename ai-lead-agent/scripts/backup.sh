#!/usr/bin/env bash
# Dumps the Postgres database to ./backups (a named docker volume mounted
# into the agent container) with a timestamped filename, and prunes backups
# older than 14 days. Intended to run from a host cron job:
#   0 3 * * * cd /path/to/ai-lead-agent && ./scripts/backup.sh >> /var/log/ai-lead-agent-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."

TIMESTAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_DIR="./backups"
mkdir -p "$BACKUP_DIR"

set -a
source .env
set +a

FILE="$BACKUP_DIR/leadagent-${TIMESTAMP}.sql.gz"
echo "[backup] dumping database to $FILE"
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$FILE"

echo "[backup] pruning backups older than 14 days"
find "$BACKUP_DIR" -name 'leadagent-*.sql.gz' -mtime +14 -delete

echo "[backup] done: $(ls -lh "$FILE" | awk '{print $5}')"
