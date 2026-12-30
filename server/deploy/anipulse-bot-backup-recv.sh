#!/usr/bin/env bash
# Приёмник зашифрованных резервных копий ботов AnimuPuls_TG с DE VPS на Moscow VPS (SSH forced-command).
# Ключ шифрования (/etc/anipulse/bot-backup.key) НИКОГДА не копируется на Moscow VPS;
# сюда попадают исключительно AES-256-GCM архивы БД ботов и журнала отписок.
set -euo pipefail
umask 077

DEST_DIR="${ANIPULSE_BOT_BACKUP_RECV_DIR:-/opt/anipulse/backups-bots-de}"
MAX_BYTES=$((64 * 1024 * 1024))
KEEP_COUNT=14

read -r NAME EXPECTED_SIZE EXPECTED_SHA256 EXTRA <<< "${SSH_ORIGINAL_COMMAND:-}"
if [ -n "${EXTRA:-}" ]; then
  echo "ERR: unexpected extra arguments" >&2
  exit 1
fi

BOTS_RE='^anipulse-bots-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}(-[0-9a-f]{4})?\.tar\.gz\.enc$'
UNSUB_RE='^anipulse-bot-unsub-[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}(-[0-9a-f]{4})?\.jsonl\.gz\.enc$'

if [[ "${NAME:-}" =~ $BOTS_RE ]]; then
  STREAM_RE="$BOTS_RE"
elif [[ "${NAME:-}" =~ $UNSUB_RE ]]; then
  STREAM_RE="$UNSUB_RE"
else
  echo "ERR: invalid bot backup filename" >&2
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

while [[ "$DEST_DIR" == */ ]]; do DEST_DIR="${DEST_DIR%/}"; done
[[ -n "$DEST_DIR" && ! -L "$DEST_DIR" ]] || { echo "ERR: unsafe destination" >&2; exit 1; }
mkdir -p "$DEST_DIR"
chmod 700 "$DEST_DIR"

TMP_FILE="$(mktemp "$DEST_DIR/.incoming.XXXXXX")"
trap 'rm -f "$TMP_FILE"' EXIT

# Читаем не более MAX_BYTES + 1 байт, чтобы отсечь переполнение диска
head -c $((MAX_BYTES + 1)) > "$TMP_FILE"
SIZE="$(stat -c '%s' "$TMP_FILE")"
if [ "$SIZE" -le 0 ] || [ "$SIZE" -gt "$MAX_BYTES" ] || [ "$SIZE" -ne "$EXPECTED_SIZE" ]; then
  echo "ERR: bot backup payload size mismatch (got $SIZE, expected $EXPECTED_SIZE)" >&2
  exit 1
fi

ACTUAL_SHA256="$(sha256sum "$TMP_FILE" | awk '{print $1}')"
if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
  echo "ERR: bot backup sha256 mismatch" >&2
  exit 1
fi

chmod 600 "$TMP_FILE"
# На Linux публикация и ротация проходят под общей блокировкой каталога.
if [[ "$OSTYPE" == linux* ]]; then
  exec 9<"$DEST_DIR"
  flock -x 9
fi
regular_file() {
  [[ -f "$1" && ! -L "$1" && "$(stat -c '%h' -- "$1")" == 1 ]]
}
TARGET="$DEST_DIR/$NAME"
CANDIDATE="$TMP_FILE"
if [[ -L "$TARGET" || -e "$TARGET" ]]; then
  if ! regular_file "$TARGET" || ! cmp -s -- "$TARGET" "$TMP_FILE"; then
    echo "ERR: unsafe or conflicting bot backup" >&2
    exit 1
  fi
  # Идентичная повторная доставка сохраняет исходное время изменения.
  CANDIDATE="$TARGET"
fi

# Раздельные 14 копий каждого потока. Для разных секунд приоритет имеет
# дата UTC в имени, mtime различает лишь несколько снимков в одну секунду.
NOW="$(date +%s)"
declare -a ranked=() stamps=()
rank_archive() {
  local file="$1" name="$2" utc stamp i
  [[ "$name" =~ -([0-9]{4}-[0-9]{2}-[0-9]{2})_([0-9]{2})-([0-9]{2})-([0-9]{2}) ]] || return 1
  utc="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[4]}"
  stamp="$(date -u -d "$utc" +%s 2>/dev/null)" || return 1
  [[ "$(date -u -d "@$stamp" '+%F %T')" == "$utc" ]] && (( stamp <= NOW )) || return 1
  i=${#ranked[@]}
  while (( i > 0 )); do
    if (( stamp < stamps[i-1] )) || { (( stamp == stamps[i-1] )) && [[ ! "$file" -nt "${ranked[i-1]}" ]]; }; then
      break
    fi
    ranked[i]="${ranked[i-1]}"
    stamps[i]="${stamps[i-1]}"
    i=$((i - 1))
  done
  ranked[i]="$file"
  stamps[i]="$stamp"
}

shopt -s nullglob
for file in "$DEST_DIR"/anipulse-bot*.gz.enc; do
  [[ "$file" != "$TARGET" && "${file##*/}" =~ $STREAM_RE ]] && regular_file "$file" || continue
  rank_archive "$file" "${file##*/}" || continue
done
rank_archive "$CANDIDATE" "$NAME" || { echo "ERR: invalid bot backup date" >&2; exit 1; }
for file in "${ranked[@]:KEEP_COUNT}"; do
  if [[ "$file" == "$CANDIDATE" ]]; then
    echo "ERR: bot backup outside retention window" >&2
    exit 1
  fi
done
if [[ "$CANDIDATE" == "$TMP_FILE" ]]; then
  ln -T -- "$TMP_FILE" "$TARGET"
fi
for file in "${ranked[@]:KEEP_COUNT}"; do
  regular_file "$file" || continue
  rm -- "$file"
done
[[ -f "$TARGET" && ! -L "$TARGET" ]] && cmp -s -- "$TARGET" "$TMP_FILE" || exit 1

echo "OK $NAME $SIZE $ACTUAL_SHA256"
