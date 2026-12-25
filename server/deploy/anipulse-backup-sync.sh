#!/usr/bin/env bash
# Отправка последнего зашифрованного бэкапа (*.json.gz.enc) с Moscow VPS на NL VPS.
# Запускается таймером anipulse-backup-sync.timer через 15 минут после anipulse-backup.timer.
set -euo pipefail
umask 077

BACKUP_DIR="/opt/anipulse/backups"
KEY_FILE="/etc/anipulse/backup-sync.key"
KNOWN_HOSTS="/etc/anipulse/backup-sync.known_hosts"
REMOTE_HOST="${ANIPULSE_BACKUP_SYNC_HOST:-root@anipulsetv.duckdns.org}"
MAX_AGE_SEC=21600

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

MTIME="$(stat -c '%Y' "$LATEST")"
NOW="$(date +%s)"
AGE="$((NOW - MTIME))"
if [ "$AGE" -gt "$MAX_AGE_SEC" ]; then
  echo "ERR: latest backup $BASENAME is older than 6h (${AGE}s)" >&2
  exit 1
fi

EXPECTED_SIZE="$(stat -c '%s' "$LATEST")"
if [ "$EXPECTED_SIZE" -le 0 ]; then
  echo "ERR: empty backup payload: $BASENAME" >&2
  exit 1
fi
EXPECTED_SHA256="$(sha256sum "$LATEST" | awk '{print $1}')"

for attempt in 1 2 3; do
  if ssh \
    -i "$KEY_FILE" \
    -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$KNOWN_HOSTS" \
    -o IdentitiesOnly=yes \
    -o ConnectTimeout=20 \
    -o ServerAliveInterval=15 \
    -o ServerAliveCountMax=3 \
    "$REMOTE_HOST" \
    "$BASENAME $EXPECTED_SIZE $EXPECTED_SHA256" < "$LATEST"; then
    exit 0
  fi
  echo "WARN: backup sync attempt $attempt failed for $BASENAME" >&2
  if [ "$attempt" -lt 3 ]; then
    sleep $((attempt * 5))
  fi
done

echo "ERR: backup sync failed after 3 attempts for $BASENAME" >&2
exit 1
