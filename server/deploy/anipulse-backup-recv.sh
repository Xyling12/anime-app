#!/usr/bin/env bash
# Приёмник зашифрованных резервных копий AniPulse на NL VPS (SSH forced-command).
# Ключ шифрования (/etc/anipulse/backup.key) остаётся только на Moscow VPS;
# сюда попадают исключительно AES-256-GCM архивы *.json.gz.enc.
set -euo pipefail
umask 077

DEST_DIR="/opt/anipulse/backups-moscow"
MAX_BYTES=$((64 * 1024 * 1024))
KEEP_COUNT=14

read -r NAME EXPECTED_SIZE EXPECTED_SHA256 EXTRA <<< "${SSH_ORIGINAL_COMMAND:-}"
if [ -n "${EXTRA:-}" ]; then
  echo "ERR: unexpected extra arguments" >&2
  exit 1
fi
if [[ ! "${NAME:-}" =~ ^anipulse-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}\.json\.gz\.enc$ ]]; then
  echo "ERR: invalid backup filename" >&2
  exit 1
fi
if [[ ! "${EXPECTED_SIZE:-}" =~ ^[1-9][0-9]{0,8}$ ]] || [ "$EXPECTED_SIZE" -gt "$MAX_BYTES" ]; then
  echo "ERR: invalid expected size" >&2
  exit 1
fi
if [[ ! "${EXPECTED_SHA256:-}" =~ ^[0-9a-f]{64}$ ]]; then
  echo "ERR: invalid expected sha256" >&2
  exit 1
fi

mkdir -p "$DEST_DIR"
chmod 700 "$DEST_DIR"

TMP_FILE="$(mktemp "$DEST_DIR/.incoming.XXXXXX")"
trap 'rm -f "$TMP_FILE"' EXIT

# Читаем не более MAX_BYTES + 1 байт, чтобы отсечь переполнение диска
head -c $((MAX_BYTES + 1)) > "$TMP_FILE"
SIZE="$(stat -c '%s' "$TMP_FILE")"
if [ "$SIZE" -le 0 ] || [ "$SIZE" -gt "$MAX_BYTES" ] || [ "$SIZE" -ne "$EXPECTED_SIZE" ]; then
  echo "ERR: backup payload size mismatch (got $SIZE, expected $EXPECTED_SIZE)" >&2
  exit 1
fi

ACTUAL_SHA256="$(sha256sum "$TMP_FILE" | awk '{print $1}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  echo "ERR: backup sha256 mismatch" >&2
  exit 1
fi

chmod 600 "$TMP_FILE"
mv -f "$TMP_FILE" "$DEST_DIR/$NAME"

# Храним последние KEEP_COUNT зашифрованных копий
mapfile -t OLD_FILES < <(ls -1t "$DEST_DIR"/anipulse-backup-*.json.gz.enc 2>/dev/null | tail -n +$((KEEP_COUNT + 1)))
if [ "${#OLD_FILES[@]}" -gt 0 ]; then
  rm -f -- "${OLD_FILES[@]}"
fi

echo "OK $NAME $SIZE $ACTUAL_SHA256"
