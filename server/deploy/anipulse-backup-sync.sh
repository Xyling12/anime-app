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
  # Копирование меняет mtime. Сначала сравниваем метку создания в UTC,
  # затем mtime для нескольких запусков за одну секунду.
  local file name stamp newest="" best="" ambiguous=0
  for file in "${files[@]}"; do
    name="${file##*/}"
    if [[ ! "$name" =~ -([0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2})(-([0-9]{2}))?(-[a-f0-9]{4})?\. ]]; then
      echo "ERR: unexpected backup timestamp" >&2
      return 1
    fi
    stamp="${BASH_REMATCH[1]}-${BASH_REMATCH[3]:-00}"
    if [[ "$stamp" > "$newest" || ( "$stamp" == "$newest" && "$file" -nt "$best" ) ]]; then
      newest="$stamp"
      best="$file"
      ambiguous=0
    elif [[ "$stamp" == "$newest" && ! "$best" -nt "$file" ]]; then
      ambiguous=1
    fi
  done
  if (( ambiguous )); then
    echo "ERR: ambiguous latest backup timestamp" >&2
    return 1
  fi
  printf '%s\n' "$best"
}

check_file() {
  local file_path="$1"
  local expected_re="$2"
  local basename_str mtime now age created
  if [ ! -f "$file_path" ] || [ ! -r "$file_path" ] || [ ! -s "$file_path" ] || [ -L "$file_path" ]; then
    echo "ERR: missing or invalid required backup stream" >&2
    return 1
  fi

  basename_str="$(basename "$file_path")"
  if [[ ! "$basename_str" =~ $expected_re ]]; then
    echo "ERR: unexpected backup filename: $basename_str" >&2
    return 1
  fi

  [[ "$basename_str" =~ -([0-9]{4}-[0-9]{2}-[0-9]{2})_([0-9]{2})-([0-9]{2})(-([0-9]{2}))? ]] || return 1
  created="$(date -u -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[5]:-00}" +%s)" || return 1
  mtime="$(stat -c '%Y' "$file_path")" || return 1
  now="$(date +%s)" || return 1
  age="$((now - mtime))"
  if (( age > MAX_AGE_SEC || age < 0 || now - created > MAX_AGE_SEC || now < created )); then
    echo "ERR: latest backup is outside freshness window" >&2
    return 1
  fi
  printf '%s\n' "$created"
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
main_created="$(check_file "$LATEST_MAIN" "$BACKUP_RE")"
journal_created="$(check_file "$LATEST_DELETIONS" "$DELETIONS_RE")"
# Изображения относятся к конкретному снимку, включая суффикс повтора.
# Более свежий файл может остаться от прерванного запуска. Журнал выбираем независимо.
snapshot_id="${LATEST_MAIN##*/}"
snapshot_id="${snapshot_id#anipulse-backup-}"
snapshot_id="${snapshot_id%.json.gz.enc}"
LATEST_AVATARS="$BACKUP_DIR/anipulse-avatars-${snapshot_id}.tar.gz.enc"
avatars_created="$(check_file "$LATEST_AVATARS" "$AVATARS_RE")"
if (( journal_created < main_created || avatars_created != main_created )); then
  echo "ERR: recovery streams predate main backup" >&2
  exit 1
fi

# Основной архив не должен попасть на второй узел раньше его журнала.
send_file "$LATEST_DELETIONS"
send_file "$LATEST_AVATARS"
send_file "$LATEST_MAIN"

exit 0
