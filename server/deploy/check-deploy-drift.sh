#!/bin/bash
# ==============================================================================
# Сверка боевых файлов с репозиторием (московский VPS + опционально DE-зеркало)
# ==============================================================================
# Только чтение. Код ботов сверяем по суммам, остальные файлы нормализуем
# во временном каталоге. Без NL_HOST проверяется только Москва.
#
#   HOST=anipulsetv.ru ./server/deploy/check-deploy-drift.sh
#   HOST=anipulsetv.ru NL_HOST=<nl-host> ./server/deploy/check-deploy-drift.sh
#
# Коды выхода: 0 — расхождений нет, 1 — есть, 2 — не удалось проверить.
# ==============================================================================

ssh_run_on() {
  local target_host="$1" cmd="$2"
  ssh -i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 "root@$target_host" "$cmd" 2>/dev/null
}

red() { printf '\033[31m%s\033[0m\n' "$1"; }
grn() { printf '\033[32m%s\033[0m\n' "$1"; }
yel() { printf '\033[33m%s\033[0m\n' "$1"; }

# Нормализация делается ТОЛЬКО локально:
#   * убирается CR (Windows CRLF vs Linux LF);
#   * в режиме skip-header убираются строки-комментарии, пустые строки и
#     приводится dashed-IP вида N-N-N-N.sslip.io к плейсхолдеру <SERVER_IP_DASHED>.sslip.io.
normalize() {
  local file="$1" mode="$2"
  if [ "$mode" = "skip-header" ]; then
    tr -d '\015' < "$file" \
      | grep -v '^[[:space:]]*#' \
      | grep -v '^[[:space:]]*$' \
      | sed -E 's/[0-9]{1,3}(-[0-9]{1,3}){3}\.sslip\.io/<SERVER_IP_DASHED>.sslip.io/g'
  else
    tr -d '\015' < "$file"
  fi
}

compare_host() {
  local target_host="$1" remote="$2" local_file="$3" title="$4" mode="${5:-exact}"
  checked=$((checked + 1))

  if [ ! -f "$REPO_DIR/$local_file" ]; then
    yel "  [?]           $title — нет в репозитории: $local_file"
    drift=$((drift + 1))
    return
  fi

  local fetched="$TMP_DIR/file-$checked" rc=0
  ssh_run_on "$target_host" "test -e '$remote' || exit 44; cat '$remote'" > "$fetched" || rc=$?
  if [ "$rc" -eq 44 ]; then
    red "  [РАСХОЖДЕНИЕ] На сервере отсутствует файл ($title)"
    drift=$((drift + 1))
    return
  fi
  if [ "$rc" -ne 0 ] || [ ! -s "$fetched" ]; then
    yel "  [?]           $title — не удалось прочитать $remote на сервере"
    unverified=$((unverified + 1))
    return
  fi

  if [ "$mode" = "skip-header" ] && grep -q '<SERVER_IP_DASHED>' "$fetched"; then
    red "  [ОШИБКА]      $title — на сервере остался незаменённый плейсхолдер <SERVER_IP_DASHED>"
    drift=$((drift + 1))
    return
  fi

  local remote_sum local_sum
  if ! remote_sum=$(normalize "$fetched" "$mode" | sha256sum | cut -d' ' -f1) ||
     ! local_sum=$(normalize "$REPO_DIR/$local_file" "$mode" | sha256sum | cut -d' ' -f1); then
    yel "  [?]           $title — не удалось вычислить контрольные суммы"
    unverified=$((unverified + 1))
    return
  fi

  if [ "$remote_sum" = "$local_sum" ]; then
    grn "  [ок]          $title"
  else
    red "  [РАСХОЖДЕНИЕ] $title"
    echo "                сервер: $remote"
    echo "                репо:   $local_file"
    drift=$((drift + 1))
  fi
}

# Только статические файлы поставки Q2. Не обходить дерево сервера и не
# включать окружение, локальные конфиги, базы, журналы или каталоги данных.
bot_files=(
  requirements.txt
  bot/main.py bot/db.py bot/history_keys.py bot/unsub_journal.py bot/plus_bridge.py
  bot/handlers/callbacks.py bot/handlers/subscriptions.py
  vk_bot/main.py vk_bot/client.py vk_bot/handlers.py vk_bot/keyboards.py vk_bot/store.py vk_bot/offline_check.py
  shorts/content.py scripts/flush_pending_comments.py
  scripts/local_bot_check.py scripts/local_vk_check.py
  scripts/backup_bot_data.py deploy/anipulse-bot-backup-sync.sh
)

compare_bot_sources() {
  local file local_path sum line
  # Один запрос на весь список. Имена берём из локального списка, не из ответа.
  if ! printf '%s\n' "${bot_files[@]}" | ssh_run_on "$NL_HOST" '
    cd /opt/anipulse/AnimuPuls_TG || exit 1
    while IFS= read -r file; do
      if [ -f "$file" ] && [ ! -L "$file" ]; then
        sha256sum --text -- "$file" || exit 1
      else
        printf "MISSING  %s\n" "$file"
      fi
    done' > "$TMP_DIR/bots.sha256"; then
    red "  [?]           Не получены контрольные суммы кода ботов на DE"
    unverified=$((unverified + 1))
    return
  fi
  for file in "${bot_files[@]}"; do
    checked=$((checked + 1))
    local_path="$REPO_DIR/../AnimuPuls_TG/$file"
    if ! IFS= read -r line || [[ "${line#*  }" != "$file" || ! "$line" =~ ^([0-9a-f]{64}|MISSING)[[:space:]]{2} ]]; then
      red "  [?]           Неполный ответ при сверке кода ботов ($file)"
      unverified=$((unverified + 1))
      return
    fi
    if [[ "$line" == "MISSING  $file" ]]; then
      red "  [РАСХОЖДЕНИЕ] На DE отсутствует обычный файл ботов ($file)"
      drift=$((drift + 1))
    elif [[ ! -f "$local_path" || -L "$local_path" ]] ||
         ! sum=$(normalize "$local_path" exact | sha256sum | cut -d' ' -f1); then
      yel "  [?]           Не проверен локальный файл ботов ($file)"
      unverified=$((unverified + 1))
    elif [[ "$line" == "$sum  $file" ]]; then
      grn "  [ок]          Код ботов ($file)"
    else
      red "  [РАСХОЖДЕНИЕ] Код ботов ($file)"
      drift=$((drift + 1))
    fi
  done < "$TMP_DIR/bots.sha256"
}

check_local_deploy_completeness() {
  echo ""
  echo "── Локальная комплектность выкладки (server/*.js <-> DEPLOY.md <-> check-deploy-drift.sh)"
  local deploy_doc="$REPO_DIR/server/deploy/DEPLOY.md"
  local modules_line
  modules_line=$(tr -d '\015' < "$deploy_doc" | grep -m1 '^MODULES=".*"$' | sed -E 's/^MODULES="(.*)"$/\1/')
  checked=$((checked + 1))
  if [ -z "$modules_line" ]; then
    red "  [ОШИБКА]      DEPLOY.md — не найдена строка MODULES=\"...\""
    drift=$((drift + 1))
    return
  fi
  local missing_doc="" missing_self="" f name
  for f in "$REPO_DIR"/server/*.js; do
    [ -f "$f" ] || continue
    name="$(basename "$f")"
    [ "$name" = "hls-relay.js" ] && continue
    case " $modules_line " in
      *" $name "*) ;;
      *) missing_doc="$missing_doc $name" ;;
    esac
    if ! grep -Fq "server/$name" "$REPO_DIR/server/deploy/check-deploy-drift.sh"; then
      missing_self="$missing_self $name"
    fi
  done
  if [ -z "$missing_doc" ] && [ -z "$missing_self" ]; then
    grn "  [ок]          Все модули server/*.js синхронизированы в DEPLOY.md и check-deploy-drift.sh"
  else
    [ -n "$missing_doc" ] && red "  [РАСХОЖДЕНИЕ] В DEPLOY.md MODULES пропущены:$missing_doc"
    [ -n "$missing_self" ] && red "  [РАСХОЖДЕНИЕ] В check-deploy-drift.sh пропущены:$missing_self"
    drift=$((drift + 1))
  fi
}

# При подключении из локальных тестов доступны только функции и список поставки.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi
set -uo pipefail
if (( $# > 1 )) || [[ $# == 1 && $1 != --local-only ]]; then
  echo "Допустимый параметр: --local-only" >&2
  exit 2
fi

HOST="${HOST:-anipulsetv.ru}"
NL_HOST="${NL_HOST:-}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_DIR="$(mktemp -d)" || exit 2
trap 'rm -rf "$TMP_DIR"' EXIT
drift=0
checked=0
unverified=0

echo "=============================================="
echo " Сверка прода с репозиторием"
echo " Время: $(date -Is)"
echo "=============================================="

if [ "${1:-}" = "--local-only" ]; then
  check_local_deploy_completeness
  echo ""
  echo "=============================================="
  echo " Проверено: $checked, расхождений: $drift"
  echo "=============================================="
  if [ "$drift" -gt 0 ]; then
    exit 1
  fi
  grn " Расхождений нет."
  exit 0
fi

if ! ssh_run_on "$HOST" 'echo ok' | grep -q ok; then
  red "Нет доступа к основному серверу, проверить не удалось."
  exit 2
fi

check_local_deploy_completeness

echo ""
echo "── Основной VPS (API-шлюз, бэкапы, Caddy)"
compare_host "$HOST" /opt/anipulse/gateway.js           server/gateway.js                                 "Шлюз API (gateway.js)"
compare_host "$HOST" /opt/anipulse/account-deletion.js  server/account-deletion.js                        "Удаление аккаунта и журнал удалений (account-deletion.js)"
compare_host "$HOST" /opt/anipulse/proxy-security.js    server/proxy-security.js                          "Защита прокси (proxy-security.js)"
compare_host "$HOST" /opt/anipulse/analytics-store.js   server/analytics-store.js                         "Хранилище аналитики (analytics-store.js)"
compare_host "$HOST" /opt/anipulse/playback-telemetry.js server/playback-telemetry.js                     "Телеметрия воспроизведения (playback-telemetry.js)"
compare_host "$HOST" /opt/anipulse/anilibria-match.js   server/anilibria-match.js                         "Индекс AniLiberty 1080p (anilibria-match.js)"
compare_host "$HOST" /opt/anipulse/backup.js            server/backup.js                                  "Резервное копирование (backup.js)"
compare_host "$HOST" /opt/anipulse/bug-report-store.js  server/bug-report-store.js                        "Хранилище баг-репортов (bug-report-store.js)"
compare_host "$HOST" /opt/anipulse/data-retention.js    server/data-retention.js                          "Сроки хранения (data-retention.js)"
compare_host "$HOST" /opt/anipulse/donate.js            server/donate.js                                  "Контур меценатов ЮMoney (donate.js)"
compare_host "$HOST" /opt/anipulse/donate-funnel.js     server/donate-funnel.js                           "Воронка поддержки (donate-funnel.js)"
compare_host "$HOST" /opt/anipulse/watch-party.js       server/watch-party.js                             "Комнаты «Смотреть вместе» (watch-party.js)"
compare_host "$HOST" /opt/anipulse/sync-durability.js   server/sync-durability.js                      "Журнал прогресса (sync-durability.js)"
compare_host "$HOST" /opt/anipulse/wave3.js             server/wave3.js                                   "Семейные профили, аналитика, списки, голоса (wave3.js)"
compare_host "$HOST" /opt/anipulse/hls-sign.js          server/hls-sign.js                                "HMAC-подпись HLS и edge-перезапись (hls-sign.js)"
compare_host "$HOST" /opt/anipulse/kodik-check.js       server/kodik-check.js                             "Проверка Kodik (kodik-check.js)"
compare_host "$HOST" /opt/anipulse/kodik-decode.js      server/kodik-decode.js                            "Декодер Kodik (kodik-decode.js)"
compare_host "$HOST" /opt/anipulse/kodik-dubs.js        server/kodik-dubs.js                              "Озвучки и серии Kodik (kodik-dubs.js)"
compare_host "$HOST" /opt/anipulse/kodik-redirect.js    server/kodik-redirect.js                          "Редирект фронтов Kodik (kodik-redirect.js)"
compare_host "$HOST" /opt/anipulse/upstream-throttle.js server/upstream-throttle.js                       "Лимитер апстримов (upstream-throttle.js)"
compare_host "$HOST" /opt/anipulse/legal-pages.js       server/legal-pages.js                             "Юридические страницы (legal-pages.js)"
compare_host "$HOST" /opt/anipulse/moderation-filters.js server/moderation-filters.js                     "Фильтры модерации и почты (moderation-filters.js)"
compare_host "$HOST" /opt/anipulse/tv-auth.js           server/tv-auth.js                                 "QR-авторизация ТВ (tv-auth.js)"
compare_host "$HOST" /opt/anipulse/upstream-http.js     server/upstream-http.js                           "HTTP-клиент апстримов и постеров (upstream-http.js)"
compare_host "$HOST" /opt/anipulse/stats-and-ranking.js server/stats-and-ranking.js                       "Статистика, компакция и рейтинг (stats-and-ranking.js)"
compare_host "$HOST" /opt/anipulse/app-version.json     server/deploy/app-version.json                    "Манифест OTA-версии (app-version.json)"
compare_host "$HOST" /etc/systemd/system/anipulse-gateway.service server/deploy/anipulse-gateway.service  "Юнит шлюза (anipulse-gateway.service)"
compare_host "$HOST" /etc/systemd/system/anipulse-gateway.service.d/security.conf server/deploy/anipulse-gateway.security.conf "Sandboxing шлюза (security.conf)"
compare_host "$HOST" /etc/systemd/system/anipulse-backup.service server/deploy/anipulse-backup.service    "Юнит ежедневного бэкапа (anipulse-backup.service)"
compare_host "$HOST" /etc/systemd/system/anipulse-backup.timer   server/deploy/anipulse-backup.timer      "Таймер ежедневного бэкапа (anipulse-backup.timer)"
compare_host "$HOST" /usr/local/sbin/anipulse-backup-sync        server/deploy/anipulse-backup-sync.sh    "Синхронизация бэкапа на NL (anipulse-backup-sync.sh)"
compare_host "$HOST" /usr/local/sbin/anipulse-bot-backup-recv    server/deploy/anipulse-bot-backup-recv.sh "Приёмник копий ботов с DE (anipulse-bot-backup-recv.sh)"
compare_host "$HOST" /etc/systemd/system/anipulse-backup-sync.service server/deploy/anipulse-backup-sync.service "Юнит off-site бэкапа (anipulse-backup-sync.service)"
compare_host "$HOST" /etc/systemd/system/anipulse-backup-sync.timer   server/deploy/anipulse-backup-sync.timer   "Таймер off-site бэкапа (anipulse-backup-sync.timer)"
compare_host "$HOST" /usr/local/sbin/anipulse-build-gc server/deploy/anipulse-build-gc.py "Очистка стадий сборки сайта"
compare_host "$HOST" /etc/systemd/system/anipulse-build-gc.service server/deploy/anipulse-build-gc.service "Служба очистки стадий"
compare_host "$HOST" /etc/systemd/system/anipulse-build-gc.timer server/deploy/anipulse-build-gc.timer "Таймер очистки стадий"
compare_host "$HOST" /usr/local/sbin/takertap-daily-backup server/deploy/takertap-daily-backup.py "Ротация ежедневных копий TakerTap"
compare_host "$HOST" /etc/systemd/system/takertap-db-backup.service.d/retention.conf server/deploy/takertap-db-backup.retention.conf "Правила хранения TakerTap"
compare_host "$HOST" /etc/caddy/Caddyfile               server/deploy/Caddyfile                           "Конфиг Caddy (Caddyfile)" skip-header

if [ -n "$NL_HOST" ]; then
  echo ""
  echo "── DE Edge VPS (зеркало :8443, ретранслятор, боты и резервирование)"
  if ! ssh_run_on "$NL_HOST" 'echo ok' | grep -q ok; then
    red "Нет доступа к DE-серверу, проверить не удалось."
    exit 2
  fi
  compare_host "$NL_HOST" /opt/anipulse-relay/hls-relay.js        server/hls-relay.js                        "HLS & TG ретранслятор (hls-relay.js)"
  compare_host "$NL_HOST" /opt/anipulse-relay/hls-sign.js         server/hls-sign.js                         "Проверка HMAC-подписи (hls-sign.js)"
  compare_host "$NL_HOST" /opt/anipulse-relay/proxy-security.js   server/proxy-security.js                   "SSRF-защита ретранслятора (proxy-security.js)"
  compare_host "$NL_HOST" /etc/systemd/system/anipulse-hls-relay.service server/deploy/anipulse-hls-relay.service "Юнит ретранслятора (anipulse-hls-relay.service)"
  compare_host "$NL_HOST" /usr/local/sbin/anipulse-backup-recv    server/deploy/anipulse-backup-recv.sh      "Приёмник off-site бэкапов (anipulse-backup-recv.sh)"
  compare_host "$NL_HOST" /etc/caddy/Caddyfile server/deploy/nl-edge.Caddyfile "Конфиг Caddy на DE" skip-header
  compare_host "$NL_HOST" /etc/systemd/system/anipulse-bot.service ../AnimuPuls_TG/deploy/bot.service "Служба Telegram"
  for unit in anipulse-vk-bot.service anipulse-bot-backup.service anipulse-bot-backup.timer anipulse-bot-backup-sync.service anipulse-bot-backup-sync.timer; do
    compare_host "$NL_HOST" "/etc/systemd/system/$unit" "../AnimuPuls_TG/deploy/$unit" "Службы ботов на DE ($unit)"
  done
  compare_bot_sources
else
  yel "Узел DE пропущен (NL_HOST не задан). Проверена только Москва."
fi

echo ""
echo "=============================================="
echo " Сравнений: $checked, расхождений: $drift, ошибок проверки: $unverified"
echo "=============================================="

if [ "$unverified" -gt 0 ]; then
  red " Проверка неполная. Устраните ошибки и повторите сверку."
  exit 2
fi

if [ "$drift" -gt 0 ]; then
  red " На сервере работает не то, что лежит в git."
  echo " Прежде чем выкладывать — сверьте diff конкретного файла."
  exit 1
fi

grn " Расхождений нет."
exit 0
