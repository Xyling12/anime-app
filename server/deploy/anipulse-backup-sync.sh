#!/usr/bin/env bash
# Отправка последнего зашифрованного бэкапа (*.json.gz.enc) с Moscow VPS на NL VPS.
# Запускается таймером anipulse-backup-sync.timer через 15 минут после anipulse-backup.timer.
set -euo pipefail
umask 077

BACKUP_DIR="/opt/anipulse/backups"
KEY_FILE="/etc/anipulse/backup-sync.key"
KNOWN_HOSTS="/etc/anipulse/backup-sync.known_hosts"
REMOTE_HOST="${ANIPULSE_BACKUP_SYNC_HOST:-root@anipulsetv.duckdns.org}"

LATEST="$(ls -1t "$BACKUP_DIR"/anipulse-backup-*.json.gz.enc 2>/dev/null | head -n 1 || true)"
if [ -z "$LATEST" ] || [ ! -r "$LATEST" ]; then
  echo "ERR: encrypted backup not found in $BACKUP_DIR" >&2
  exit 1
fi

BASENAME="$(basename "$LATEST")"
if [[ ! "$BASENAME" =~ ^anipulse-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}\.json\.gz\.enc$ ]]; then
  echo "ERR: unexpected backup filename: $BASENAME" >&2
  exit 1
fi

ssh \
  -i "$KEY_FILE" \
  -o BatchMode=yes \
  -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$KNOWN_HOSTS" \
  -o IdentitiesOnly=yes \
  -o ConnectTimeout=20 \
  "$REMOTE_HOST" \
  "$BASENAME" < "$LATEST"
