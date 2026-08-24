#!/usr/bin/env bash
# Imports every workflow in n8n/workflows/ into the running n8n container,
# then explicitly publishes (activates) each one by the id embedded in its
# own JSON. n8n's CLI always imports as inactive regardless of the JSON's
# "active" field (a deliberate n8n safety default), and its bulk activation
# flag (`update:workflow --all`) was removed in favor of per-id
# `publish:workflow --id=<id>` — so we do exactly that, one id per file.
# Safe to re-run: import upserts by id, and re-publishing an already-active
# workflow is a no-op.
set -euo pipefail
cd "$(dirname "$0")/.."

for f in n8n/workflows/*.json; do
  name=$(basename "$f")
  # The workflow's own top-level "id" is always the last "id" key in the
  # file (see scripts/generate-n8n-workflows.mjs — it's set last on the
  # object), so the last match is reliably the workflow id, not a node id.
  id=$(grep -o '"id": *"[^"]*"' "$f" | tail -1 | sed -E 's/.*"([^"]+)"$/\1/')
  echo "[import-workflows] importing $name (id=$id)"
  docker compose exec -T n8n n8n import:workflow --input="/workflows/$name"
  echo "[import-workflows] publishing $name"
  docker compose exec -T n8n n8n publish:workflow --id="$id"
done
echo "[import-workflows] restarting n8n so the newly-published schedules take effect"
docker compose restart n8n
echo "[import-workflows] done"
