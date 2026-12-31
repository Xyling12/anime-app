#!/usr/bin/env bash
# Приёмник зашифрованных резервных копий AniPulse на DE VPS (исторический алиас NL, SSH forced-command).
# Ключ шифрования (/etc/anipulse/backup.key) остаётся только на Moscow VPS;
# сюда попадают исключительно AES-256-GCM архивы данных, журнала удалений и аватаров.
set -euo pipefail
umask 077
export LC_ALL=C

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

if [[ "${NAME:-}" =~ $BACKUP_RE ]]; then
  STREAM_RE="$BACKUP_RE"
elif [[ "${NAME:-}" =~ $DELETIONS_RE ]]; then
  STREAM_RE="$DELETIONS_RE"
elif [[ "${NAME:-}" =~ $AVATARS_RE ]]; then
  STREAM_RE="$AVATARS_RE"
else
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

while [[ "$DEST_DIR" == */ ]]; do DEST_DIR="${DEST_DIR%/}"; done
[[ -n "$DEST_DIR" && ! -L "$DEST_DIR" ]] || { echo "ERR: invalid destination" >&2; exit 1; }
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
# Повтор идентичной доставки не меняет mtime. На Linux сериализуем приём с ротацией.
if [[ "$OSTYPE" == linux* ]]; then
  exec 9<"$DEST_DIR"
  flock -x 9
fi
regular_archive() {
  [[ -f "$1" && ! -L "$1" && "$(stat -c '%h' -- "$1")" == 1 ]]
}
TARGET="$DEST_DIR/$NAME"
if [[ -L "$TARGET" ]] || { [[ -e "$TARGET" ]] && ! regular_archive "$TARGET"; }; then
  echo "ERR: unsafe archive destination" >&2
  exit 1
fi
CANDIDATE="$TMP_FILE"
if [[ -f "$TARGET" ]]; then
  if ! cmp -s -- "$TARGET" "$TMP_FILE"; then
    echo "ERR: conflicting backup payload" >&2
    exit 1
  fi
  CANDIDATE="$TARGET"
fi

# Чужие файлы, ссылки и несуществующие календарные даты не участвуют.
# Сначала считаем место полученного архива, до публикации и удаления файлов.
declare -a ranked=() stamps=()
rank_archive() {
  local file="$1" name="$2" stamp i
  [[ "$name" =~ -([0-9]{4}-[0-9]{2}-[0-9]{2})_([0-9]{2})-([0-9]{2})(-([0-9]{2}))? ]] || return 1
  stamp="${BASH_REMATCH[1]}_${BASH_REMATCH[2]}-${BASH_REMATCH[3]}-${BASH_REMATCH[5]:-00}"
  local utc="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[5]:-00}"
  [[ "$(date -u -d "$utc" '+%Y-%m-%d_%H-%M-%S' 2>/dev/null)" == "$stamp" ]] || return 1
  i=${#ranked[@]}
  while (( i > 0 )); do
    if [[ "$stamp" < "${stamps[i-1]}" || ( "$stamp" == "${stamps[i-1]}" && ! "$file" -nt "${ranked[i-1]}" ) ]]; then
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
for file in "$DEST_DIR"/anipulse-*.gz.enc; do
  [[ "$file" != "$TARGET" && "${file##*/}" =~ $STREAM_RE ]] && regular_archive "$file" || continue
  rank_archive "$file" "${file##*/}" || continue
done
rank_archive "$CANDIDATE" "$NAME" || { echo "ERR: invalid backup timestamp" >&2; exit 1; }
check_candidate() {
  local file
  for file in "${ranked[@]:KEEP_COUNT}"; do
    if [[ "$file" == "$CANDIDATE" ]]; then
      echo "ERR: received archive outside retention window" >&2
      exit 1
    fi
  done
}
check_candidate

# Картинки приходят до основной базы. Если передача обрывается несколько раз,
# сохраняем до 13 последних пар, остальные места отдаём самым свежим картинкам.
# Для пар в одну секунду порядок задаёт mtime основной базы, как при её ротации.
if [[ "$STREAM_RE" == "$AVATARS_RE" ]] && (( ${#ranked[@]} > KEEP_COUNT )); then
  images=("${ranked[@]}")
  ranked=()
  stamps=()
  declare -A protected=()
  for file in "${images[@]}"; do
    name="${file##*/}"
    if [[ "$file" == "$CANDIDATE" ]]; then name="$NAME"; fi
    id="${name#anipulse-avatars-}"
    main="$DEST_DIR/anipulse-backup-${id%.tar.gz.enc}.json.gz.enc"
    regular_archive "$main" || continue
    rank_archive "$main" "${main##*/}" || continue
  done
  for main in "${ranked[@]:0:KEEP_COUNT-1}"; do
    id="${main##*/anipulse-backup-}"
    protected["anipulse-avatars-${id%.json.gz.enc}.tar.gz.enc"]=1
  done
  ranked=()
  loose=()
  for file in "${images[@]}"; do
    name="${file##*/}"
    if [[ "$file" == "$CANDIDATE" ]]; then name="$NAME"; fi
    if [[ -n "${protected[$name]:-}" ]]; then ranked+=("$file"); else loose+=("$file"); fi
  done
  ranked+=("${loose[@]}")
  check_candidate
fi
if [[ "$CANDIDATE" == "$TMP_FILE" ]]; then
  ln -T -- "$TMP_FILE" "$TARGET"
fi
for file in "${ranked[@]:KEEP_COUNT}"; do
  regular_archive "$file" || continue
  rm -- "$file"
done
[[ -f "$TARGET" && ! -L "$TARGET" ]] && cmp -s -- "$TARGET" "$TMP_FILE" || exit 1
echo "OK $NAME $SIZE $ACTUAL_SHA256"
