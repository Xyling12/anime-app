#!/usr/bin/env bash
# Приёмник зашифрованных резервных копий AniPulse на DE VPS (исторический алиас NL, SSH forced-command).
# Ключ шифрования (/etc/anipulse/backup.key) остаётся только на Moscow VPS;
# сюда попадают исключительно AES-256-GCM архивы данных, журнала удалений и аватаров.
set -euo pipefail
umask 077

DEST_DIR="${ANIPULSE_BACKUP_RECV_DIR:-/opt/anipulse/backups-moscow}"
MAX_BYTES=$((64 * 1024 * 1024))
KEEP_COUNT=14

read -r NAME EXPECTED_SIZE EXPECTED_SHA256 EXTRA <<< "${SSH_ORIGINAL_COMMAND:-}"
if [ -n "${EXTRA:-}" ]; then
  echo "ERR: unexpected extra arguments" >&2
  exit 1
fi

BACKUP_RE='^anipulse-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}(-[0-9]{2}(-[0-9a-f]{4})?)?\.json\.gz\.enc$'
DELETIONS_RE='^anipulse-deletions-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}(-[0-9]{2}(-[0-9a-f]{4})?)?\.jsonl\.gz\.enc$'
AVATARS_RE='^anipulse-avatars-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}(-[0-9]{2}(-[0-9a-f]{4})?)?\.tar\.gz\.enc$'

if [[ ! "${NAME:-}" =~ $BACKUP_RE ]] && [[ ! "${NAME:-}" =~ $DELETIONS_RE ]] && [[ ! "${NAME:-}" =~ $AVATARS_RE ]]; then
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

# Независимая ротация KEEP_COUNT=14 для каждого из 3 потоков
rotate_stream() {
  local glob_pattern="$1"
  shopt -s nullglob
  local files=("$DEST_DIR"/$glob_pattern)
  shopt -u nullglob
  if [ "${#files[@]}" -le "$KEEP_COUNT" ]; then
    return 0
  fi
  mapfile -t OLD_FILES < <(stat -c '%Y %n' "${files[@]}" | sort -k1,1nr -k2,2r | tail -n +$((KEEP_COUNT + 1)) | cut -d' ' -f2-)
  if [ "${#OLD_FILES[@]}" -gt 0 ]; then
    rm -f -- "${OLD_FILES[@]}"
  fi
}

rotate_stream "anipulse-backup-*.json.gz.enc"
rotate_stream "anipulse-deletions-*.jsonl.gz.enc"
rotate_stream "anipulse-avatars-*.tar.gz.enc"

echo "OK $NAME $SIZE $ACTUAL_SHA256"
