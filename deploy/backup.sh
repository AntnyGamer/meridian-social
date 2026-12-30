#!/usr/bin/env bash
# Automated hot backup for Meridian Social (safe while running — uses SQLite VACUUM INTO)
# Schedule via cron: 0 3 * * * /opt/meridian-social/deploy/backup.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/meridian-social}"
DATA_DIR="${DATA_DIR:-$APP_DIR/data}"
BACKUP_DIR="${BACKUP_DIR:-$DATA_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"

# 1. Atomic hot SQLite snapshot (zero downtime, WAL-safe)
# Works for BOTH Docker Compose deployments and bare-metal systemd!
DB_FILE="$DATA_DIR/meridian.sqlite"
SNAP_FILE="$BACKUP_DIR/meridian-$STAMP.sqlite"
if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qx 'meridian-social'; then
  docker exec meridian-social node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/data/meridian.sqlite'); db.exec(\"VACUUM INTO '/data/backups/meridian-$STAMP.sqlite'\"); db.close();"
  gzip -9 "$SNAP_FILE"
elif [ -f "$DB_FILE" ]; then
  node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\"); db.close();" "$DB_FILE" "$SNAP_FILE"
  gzip -9 "$SNAP_FILE"
fi

# 2. Archive media library (optional: skip if rsync'd to OCI Object Storage)
if [ -d "$DATA_DIR/media" ]; then
  tar -czf "$BACKUP_DIR/media-$STAMP.tar.gz" -C "$DATA_DIR" media
fi

# 3. Backup metadata note (NEVER copy .env into unencrypted shared buckets!)
find "$BACKUP_DIR" -type f -mtime +"$RETENTION_DAYS" -delete
echo "[meridian-backup] Completed $STAMP -> $BACKUP_DIR"
