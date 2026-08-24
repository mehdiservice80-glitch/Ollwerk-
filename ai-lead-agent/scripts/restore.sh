#!/usr/bin/env bash
# Restores a backup created by backup.sh. USE WITH CAUTION: this overwrites
# the current database.
#   ./scripts/restore.sh backups/leadagent-20260101-030000.sql.gz
set -euo pipefail
cd "$(dirname "$0")/.."

FILE="${1:?Usage: restore.sh <path-to-backup.sql.gz>}"
set -a
source .env
set +a

echo "[restore] WARNING: this will overwrite the current '$POSTGRES_DB' database."
read -r -p "Type 'yes' to continue: " CONFIRM
[ "$CONFIRM" = "yes" ] || { echo "aborted"; exit 1; }

gunzip -c "$FILE" | docker compose exec -T postgres psql -U "$POSTGRES_USER" "$POSTGRES_DB"
echo "[restore] done"
