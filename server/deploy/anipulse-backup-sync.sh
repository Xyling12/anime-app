#!/usr/bin/env bash
# Отправка последних зашифрованных копий с Moscow VPS на DE VPS (исторический алиас NL):
# - обязательный основной архив anipulse-backup-*.json.gz.enc (не старше 6 ч);
# - обязательные журнал удалений и аватары. Проверяем весь комплект до первой отправки.
# Запускается таймером anipulse-backup-sync.timer через 15 минут после anipulse-backup.timer.
set -euo pipefail
umask 077

BACKUP_DIR="${ANIPULSE_BACKUP_DIR:-/opt/anipulse/backups}"
KEY_FILE="${ANIPULSE_BACKUP_SYNC_KEY_FILE:-/etc/anipulse/backup-sync.key}"
KNOWN_HOSTS="${ANIPULSE_BACKUP_SYNC_KNOWN_HOSTS:-/etc/anipulse/backup-sync.known_hosts}"
REMOTE_HOST="${ANIPULSE_BACKUP_SYNC_HOST:-root@anipulsetv.duckdns.org}"
SSH_BIN="${ANIPULSE_BACKUP_SYNC_SSH:-ssh}"
MAX_AGE_SEC=21600

BACKUP_RE='^anipulse-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}(-[0-9]{2}(-[0-9a-f]{4})?)?\.json\.gz\.enc$'
DELETIONS_RE='^anipulse-deletions-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}(-[0-9]{2}(-[0-9a-f]{4})?)?\.jsonl\.gz\.enc$'
AVATARS_RE='^anipulse-avatars-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}(-[0-9]{2}(-[0-9a-f]{4})?)?\.tar\.gz\.enc$'

find_latest_stream() {
  local glob_pattern="$1"
  shopt -s nullglob
  local files=("$BACKUP_DIR"/$glob_pattern)
  shopt -u nullglob
  if [ "${#files[@]}" -eq 0 ]; then
    return 0
  fi
  stat -c '%Y %n' "${files[@]}" | sort -k1,1nr -k2,2r | sed -n '1p' | cut -d' ' -f2-
}

check_file() {
  local file_path="$1"
  local expected_re="$2"
  local basename_str mtime now age
  if [ ! -f "$file_path" ] || [ ! -r "$file_path" ] || [ ! -s "$file_path" ] || [ -L "$file_path" ]; then
    echo "ERR: missing or invalid required backup stream" >&2
    return 1
  fi

  basename_str="$(basename "$file_path")"
  if [[ ! "$basename_str" =~ $expected_re ]]; then
    echo "ERR: unexpected backup filename: $basename_str" >&2
    return 1
  fi

  mtime="$(stat -c '%Y' "$file_path")"
  now="$(date +%s)"
  age="$((now - mtime))"
  if [ "$age" -gt "$MAX_AGE_SEC" ] || [ "$age" -lt 0 ]; then
    echo "ERR: latest backup $basename_str is outside freshness window (${age}s)" >&2
    return 1
  fi
}

send_file() {
  local file_path="$1"
  local basename_str expected_size expected_sha256
  basename_str="$(basename "$file_path")"
  expected_size="$(stat -c '%s' "$file_path")"
  if [ "$expected_size" -le 0 ]; then
    echo "ERR: empty backup payload: $basename_str" >&2
    return 1
  fi
  expected_sha256="$(sha256sum "$file_path" | awk '{print $1}')"

  local attempt
  for attempt in 1 2 3; do
    if "$SSH_BIN" \
      -i "$KEY_FILE" \
      -o BatchMode=yes \
      -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile="$KNOWN_HOSTS" \
      -o IdentitiesOnly=yes \
      -o ConnectTimeout=20 \
      -o ServerAliveInterval=15 \
      -o ServerAliveCountMax=3 \
      "$REMOTE_HOST" \
      "$basename_str $expected_size $expected_sha256" < "$file_path"; then
      return 0
    fi
    echo "WARN: backup sync attempt $attempt failed for $basename_str" >&2
    if [ "$attempt" -lt 3 ]; then
      sleep $((attempt * 5))
    fi
  done

  echo "ERR: backup sync failed after 3 attempts for $basename_str" >&2
  return 1
}

LATEST_MAIN="$(find_latest_stream "anipulse-backup-*.json.gz.enc")"
LATEST_DELETIONS="$(find_latest_stream "anipulse-deletions-*.jsonl.gz.enc")"
LATEST_AVATARS="$(find_latest_stream "anipulse-avatars-*.tar.gz.enc")"
check_file "$LATEST_MAIN" "$BACKUP_RE"
check_file "$LATEST_DELETIONS" "$DELETIONS_RE"
check_file "$LATEST_AVATARS" "$AVATARS_RE"

# Основной архив не должен попасть на второй узел раньше его журнала.
send_file "$LATEST_DELETIONS"
send_file "$LATEST_AVATARS"
send_file "$LATEST_MAIN"

exit 0
