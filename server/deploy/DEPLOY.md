# Выкладка на боевую инфраструктуру AniPulse

Инфраструктура состоит из двух серверов:
1. **Основной VPS (`anipulsetv.ru`, Москва)**: веб-контейнер `anipulse-web-web-1` (`127.0.0.1:8091`), API-шлюз `anipulse-gateway` (`127.0.0.1:8090`, `MemoryMax=512M`), таймер ежедневных снимков данных `anipulse-backup.timer` и Caddy (`:80` / `:443`).
2. **Edge-зеркало и бот-сервер (`anipulsetv.duckdns.org:8443`, Германия)**: Caddy на `:80`/`:8443` (**порт `:443` занят `xray` — никогда не трогать `xray` и не менять `https_port 8443`!**), подписанный потоковый HLS/Telegram-ретранслятор `anipulse-hls-relay` (`127.0.0.1:8095`, `MemoryMax=128M`) и контур сообщества `AnimuPuls_TG` (`anipulse-bot.service` + таймеры Shorts/моментов/VK).

> **Главное правило:** все изменения сначала фиксируются и тестируются в git, затем выкладываются из git и проверяются через [`check-deploy-drift.sh`](check-deploy-drift.sh). Никаких ручных правок «наживую» на сервере и никакого вывода секретов или IP-адресов в логи и чат.

---

## 1. Сайт `anipulsetv.ru` (Docker)

Репозиторий [`anipulse-web`](https://github.com/Xyling12/anipulse-web), ветка `master`.
Локальная выкладка из чистого репозитория выполняется командой `pnpm.cmd run deploy:moscow`. Скрипт `scripts/deploy_moscow.ps1` собирает образ под блокировкой `/run/app-deploy.lock` и обновляет только сервис `web`. На общем узле запрещена безусловная очистка всех образов без тегов. Для сборки сайта действует отдельный таймер. При переносе на BuildKit отдельно настроить лимиты его кеша, поскольку промежуточные стадии там могут не отображаться как локальные образы.

Пост-деплой самопроверка в любой момент:

```powershell
Set-Location e:\project\project\anipulse-web
pnpm.cmd run check:site
```

Ручной деплой или откат из архива (резервный сценарий):

```bash
cd /path/to/anipulse-web
git archive --format=tar.gz -o /tmp/anipulse-web-src.tar.gz origin/master
scp /tmp/anipulse-web-src.tar.gz root@anipulsetv.ru:/tmp/

ssh root@anipulsetv.ru 'set -eu; cd /opt/migrated/anipulse-web
  exec 9>/run/app-deploy.lock
  flock -w 600 9
  TS=$(date +%Y%m%dT%H%M%SZ)
  install -d -m 0755 "app.stage.$TS"
  tar -xzf /tmp/anipulse-web-src.tar.gz -C "app.stage.$TS" --no-same-owner --no-same-permissions
  install -m 0644 "app.stage.$TS/migration/deploy/anipulse-web.Dockerfile" "app.stage.$TS/Dockerfile"
  test -s "app.stage.$TS/pnpm-lock.yaml"
  mv app "app.prev.$TS"; mv "app.stage.$TS" app
  docker compose build web && docker compose up -d web'
```

> Не заворачивайте вывод `docker compose build` в `| tail` без `set -o pipefail`: иначе ошибка сборки теряется за нулевым кодом `tail`.

---

### Контроль диска основного VPS

Таймер `anipulse-build-gc.timer` запускается каждый час с задержкой до пяти минут. Сборочная стадия Dockerfile сайта получает метку `ru.anipulsetv.build-cache=web-v1`. Образ сервера начинается с отдельного `FROM` без метки. Старые образы без метки и образы соседних проектов в очередь не попадают.

Служба берёт ту же блокировку, что и выкладка. При занятой блокировке, параллельной сборке или неготовом сайте удалений нет. Кандидат должен быть старше шести часов, без тегов и привязок к контейнерам, включая остановленные. Удаление выполняется по полному ID через `docker image rm --no-prune`. Каждый следующий образ проходит проверки заново. За запуск рассматривается до 40 стадий, предварительная проверка показывает доступные на данный момент конечные стадии. Если доступно меньше 8 ГиБ, в журнал службы пишется предупреждение.

На том же узле `takertap-db-backup.timer` запускает резервирование в 03:15 UTC. Файл `takertap-db-backup.retention.conf` заменяет только команду службы и параметры её запуска. Новая копия SQLite сначала записывается во временный файл, проверяется и атомарно заменяет снимок дня. Повреждение копии, ссылка вместо файла или изменение состава каталога прерывают ротацию. Хранятся семь последних успешных дней и по одному снимку из четырёх предыдущих недель при наличии. Ротация ограничена именами `takertap_YYYYMMDD.db`. Ручные архивы и APK не удаляются, при объёме каталога от 512 МиБ появляется предупреждение в журнале. У AniPulse действуют собственные правила для 14 снимков на каждом узле.

Проверка без удаления на основном сервере

```bash
/usr/local/sbin/anipulse-build-gc
/usr/local/sbin/takertap-daily-backup
systemctl list-timers anipulse-build-gc.timer takertap-db-backup.timer
journalctl -u anipulse-build-gc -u takertap-db-backup --since yesterday --no-pager
```

Для повторной установки сверить пять путей в `check-deploy-drift.sh`. Установить скрипты из `server/deploy` владельцем root с режимом 0755, юниты и дополнение к службе с режимом 0644. Выполнить `systemctl daemon-reload`, проверить конфигурацию через `systemd-analyze verify` и включить оба таймера. Тесты на Linux запускаются из корня репозитория командой `python3 -B server/tests/test_storage_retention.py`. Для остановки автоматической очистки достаточно отключить `anipulse-build-gc.timer`. При откате резервирования сначала проверить исходную службу TakerTap, затем убрать только дополнение `retention.conf`, перечитать конфигурацию и проверить следующий запуск.

## 2. API-шлюз `/alapi/*` и ежедневные бэкапы (`anipulsetv.ru`)

Systemd-юнит [`anipulse-gateway.service`](anipulse-gateway.service) + drop-in [`anipulse-gateway.security.conf`](anipulse-gateway.security.conf), пользователь `anipulse`, порт `127.0.0.1:8090`, лимит памяти `MemoryMax=512M`, Node 20+.

В `/opt/anipulse/` работают модули из `server/`:
`gateway.js`, `account-deletion.js`, `proxy-security.js`, `analytics-store.js`, `playback-telemetry.js`, `anilibria-match.js`, `backup.js`, `bug-report-store.js`, `data-retention.js`, `donate.js`, `donate-funnel.js`, `watch-party.js`, `wave3.js`, `hls-sign.js`, `kodik-check.js`, `kodik-decode.js`, `kodik-dubs.js`, `kodik-redirect.js`, `upstream-throttle.js`, `legal-pages.js`, `moderation-filters.js`, `tv-auth.js`, `upstream-http.js`, `stats-and-ranking.js` и манифест `app-version.json`.

Секреты лежат в `/opt/anipulse/` с правами `0600` вне git: `auth-secret`, `kodik-token`, `kodik-proxy`, `oauth.json`, `smtp.json`, `yoomoney-secret`, `edge-proxy-secret`, `tg-bridge-secret`.

### Выкладка модулей шлюза

```bash
MODULES="gateway.js account-deletion.js proxy-security.js analytics-store.js playback-telemetry.js anilibria-match.js backup.js bug-report-store.js data-retention.js donate.js donate-funnel.js watch-party.js wave3.js hls-sign.js kodik-check.js kodik-decode.js kodik-dubs.js kodik-redirect.js upstream-throttle.js legal-pages.js moderation-filters.js tv-auth.js upstream-http.js stats-and-ranking.js"

ssh root@anipulsetv.ru 'install -d -m 0755 /tmp/ap-stage'
for f in $MODULES; do
  scp "server/$f" "root@anipulsetv.ru:/tmp/ap-stage/$f"
done
scp server/deploy/app-version.json root@anipulsetv.ru:/tmp/ap-stage/app-version.json

ssh root@anipulsetv.ru 'set -eu
  TS=$(date +%F-%H%M%S)
  for f in /tmp/ap-stage/*.js; do
    node --check "$f"
  done
  cp /opt/anipulse/gateway.js "/opt/anipulse/gateway.js.bak-$TS"
  install -o anipulse -g anipulse -m 0644 /tmp/ap-stage/*.js /tmp/ap-stage/app-version.json /opt/anipulse/
  rm -rf /tmp/ap-stage
  systemctl restart anipulse-gateway
  sleep 2
  systemctl is-active anipulse-gateway'

curl -fsS -o /dev/null -w "%{http_code}\n" https://anipulsetv.ru/alapi/app-version
```

> `node --check` требует расширения `.js` (на файле вида `gateway.js.new` он падает с `ERR_UNKNOWN_FILE_EXTENSION`), поэтому staging делается в `/tmp/ap-stage/*.js` с оригинальными именами.

### Баг-репорты и ежедневные бэкапы данных

- Сводка крашей и обращений пользователей из `/opt/anipulse/bug-reports.jsonl`:
  ```bash
  ssh root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"
  ```
- Автоматический ежедневный снимок JSON-баз (`users.json`, `sync.json`, `donations.json`, `ratings.json`, `comments.json`, `analytics.json` и др., без секретов, ротация 14 архивов `0600` в `/opt/anipulse/backups`):
  [`anipulse-backup.service`](anipulse-backup.service) + [`anipulse-backup.timer`](anipulse-backup.timer) (`03:40 UTC`).

---

### Включение сроков хранения Q2

1. Установить все 24 модуля и обновить обе конфигурации служб. Оставить `ANIPULSE_RETENTION_MODE=preview` или не задавать переменную. При старте и каждые 24 часа шлюз подсчитывает кандидатов. Действующие ротация по размеру и очистка старых жалоб при загрузке остаются. Новый режим не меняет сроки операций поддержки.
2. От пользователя службы выполнить `node /opt/anipulse/data-retention.js --preview /opt/anipulse`. Проверить время системы, код выхода, счётчики и отсутствие ошибок за сутки. Числа `removed` в предварительном отчёте означают кандидатов. При ошибке даты, нехватке места или повреждении файла остановить переход. Сверить записи на закрытой копии без вывода строк в журнал. Платёжные счётчики разбираются отдельно.
3. Подтвердить свежий зашифрованный снимок и журнал, доставку и пробное восстановление. Сверить состав публичных страниц. Редакции Q2 содержат сроки, поэтому до фактического применения и профильной проверки сохранить опубликованные тексты, включая обе страницы шлюза. Для технической выкладки до публикации отдельно подготовить комплект со старой редакцией и зафиксировать ожидаемые различия.
4. В согласованное окно задать одинаковое локальное дополнение для `anipulse-gateway.service` и `anipulse-backup.service`. Не менять другие параметры служб. Проверить именно значение режима каждой службы без вывода прочих переменных. Ошибка в названии режима прервёт резервирование.

   ```ini
   [Service]
   Environment=ANIPULSE_RETENTION_MODE=apply
   ```

5. Перечитать конфигурацию systemd и перезапустить шлюз, не запуская вторую копию. Сверить итог `[retention]`, повторный просмотр, доступность сайта и шлюза, следующий снимок и таймеры. Если запуск прерван, проверить каждое хранилище отдельно. Файлы заменяются по одному. Ошибка одной замены не откатывает уже завершённые. Для остановки новой очистки вернуть обе службы в `preview`. Не загружать прежний снимок поверх рабочих данных.
6. Для ботов сначала обновить обработчики публикаций и резервного копирования, затем выполнить [проверку ботов](../../../AnimuPuls_TG/docs/BOT_RECOVERY.md). Управление `--apply-ttl` независимо от шлюза. Сверить отписки, коды и отсутствие повторной публикации. До и после выкладки сравнить файлы и конфигурацию обеих площадок.

## 3. Caddy на основном VPS (`anipulsetv.ru`)

Эталон — [`Caddyfile`](Caddyfile) (на этом же сервере работают соседние проекты, поэтому проверять `caddy validate` обязательно перед `reload`).

```bash
# На сервере заменить плейсхолдер <SERVER_IP_DASHED> на фактический dashed-IP перед валидацией!
scp server/deploy/Caddyfile root@anipulsetv.ru:/tmp/Caddyfile.new
ssh root@anipulsetv.ru 'set -eu
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-$(date +%F-%H%M%S)
  # Подставить фактический sslip-хост из текущего конфига
  SSLIP=$(grep -Eo "[0-9]+(-[0-9]+){3}\.sslip\.io" /etc/caddy/Caddyfile | head -1)
  sed "s/<SERVER_IP_DASHED>\.sslip\.io/$SSLIP/g" /tmp/Caddyfile.new > /tmp/Caddyfile.ready
  caddy validate --config /tmp/Caddyfile.ready
  install -m 0644 /tmp/Caddyfile.ready /etc/caddy/Caddyfile
  rm -f /tmp/Caddyfile.new /tmp/Caddyfile.ready
  systemctl reload caddy'
```

---

## 4. Edge-зеркало в Германии (`anipulsetv.duckdns.org:8443`) и HLS/TG-ретранслятор

Историческое имя параметра `NL_HOST` и имя файла `nl-edge.Caddyfile` сохранены для совместимости. После переезда они относятся к узлу в Германии.

Узел выполняет следующие задачи.
1. HTTPS-зеркало сайта и `/alapi/*` на `https://anipulsetv.duckdns.org:8443` для пользователей с VPN и блокировкой `.ru` / `geoip:ru` на мобильных сетях (эталон Caddy — [`nl-edge.Caddyfile`](nl-edge.Caddyfile)).
2. Потоковый ретранслятор [`server/hls-relay.js`](../hls-relay.js) (`anipulse-hls-relay.service` на `127.0.0.1:8095`):
   - `/hls/<exp>/<sig>/<host>/<path>` — стриминг `.m3u8` и `.ts` Kodik с проверкой HMAC-SHA256 подписи (`hls-sign.js`, TTL 6 ч, белый список CDN `solodcdn.com` / `libria.fun`, SSRF-фильтр `createSafeLookup`). Потоки AniLiberty при входе через зеркало переписываются шлюзом напрямую на `cache.libria.fun` (Cloudflare US) с нулевой нагрузкой на трафик VPS.
   - `/internal/tg-notify` — доставка мгновенных уведомлений владельцу в Telegram (новые донаты ЮMoney и отклонённые вебхуки), защищённая timing-safe проверкой заголовка `X-Anipulse-Edge-Secret`.
3. Контур сообщества `AnimuPuls_TG` (`/opt/anipulse/AnimuPuls_TG`, `anipulse-bot.service` + таймеры).

Секреты на немецком VPS (права `0600`, вне git):
- `/etc/caddy/anipulse-edge-secret.caddy` (`header_up X-Anipulse-Edge-Secret ...`; в `caddy.service` убран флаг `--environ`, чтобы секреты не попадали в `journalctl`);
- `/etc/anipulse/edge-proxy-secret` (совпадает с `/opt/anipulse/edge-proxy-secret` в Москве);
- `/etc/anipulse/tg-bridge-secret` (выделенный секрет моста `AnimuPuls_TG` -> `/alapi/internal/tg/*`, совпадает с `/opt/anipulse/tg-bridge-secret` в Москве);
- `/etc/anipulse/tg-notify.json` (`botToken` и `chatId` владельца);
- `/etc/anipulse/secrets/*` (OAuth/API-ключи `AnimuPuls_TG`).

> **Критическое ограничение безопасности на немецком VPS:** порт `:443` принадлежит сервису `xray`. **Категорически запрещено** останавливать/перезаписывать `xray` или переводить Caddy с `https_port 8443` на `443`.

Выкладка ретранслятора:

```bash
ssh root@<NL_HOST> 'install -d -m 0755 /tmp/ap-relay-stage'
scp server/hls-relay.js server/hls-sign.js server/proxy-security.js "root@<NL_HOST>:/tmp/ap-relay-stage/"
ssh root@<NL_HOST> 'set -eu
  for f in /tmp/ap-relay-stage/*.js; do node --check "$f"; done
  install -o anipulse -g anipulse -m 0644 /tmp/ap-relay-stage/*.js /opt/anipulse-relay/
  rm -rf /tmp/ap-relay-stage
  systemctl restart anipulse-hls-relay
  sleep 2
  systemctl is-active xray caddy anipulse-hls-relay anipulse-bot'
```

---

## 5. Контроль расхождений (`check-deploy-drift.sh`)

Перед любой выкладкой и после неё запускается read-only сверка контрольных сумм:

```bash
# Только основной сервер (Москва):
HOST=anipulsetv.ru ./server/deploy/check-deploy-drift.sh

# Оба сервера (Москва + Германия):
HOST=anipulsetv.ru NL_HOST=<NL_HOST> ./server/deploy/check-deploy-drift.sh
```

---

## 6. Шифрованные резервные копии в обоих направлениях

1. До смены версии проверить место, сохранить исходные данные, журнал и юниты. Установить на DE приёмник `anipulse-backup-recv.sh`, на основной узел `anipulse-bot-backup-recv.sh` по путям из `check-deploy-drift.sh`. Для каждого направления своя ограниченная команда и отдельный ключ отправителя. Проверить права на исполняемые файлы и пробный приём до включения таймеров.
2. Обновить `account-deletion.js`, шлюз, `backup.js`, конфигурацию службы шлюза и её дополнение, службу резервирования и `anipulse-backup-sync.sh`. Для службы `anipulse` проверить каталог `avatars` и `/var/lib/anipulse` с правами `0700`. На первой установке до появления удалений создать пустой `account-deletions.jsonl` с правами `0600` под `anipulse` только если журнала ещё никогда не было. При миграции перенести и сверить существующую цепочку. Пропавший журнал не обнулять. Сверить путь в обеих службах, перечитать юниты, проверить через `systemd-analyze verify`.
3. Для обратной передачи из DE соблюдать [регламент ботов](../../../AnimuPuls_TG/docs/BOT_RECOVERY.md). Обновить обе службы ботов и общий путь журнала до включения служб резервирования и отправки. Проверить четыре хранилища и отдельный журнал в `/opt/anipulse/backups-bots-de/` на основном узле. Ключ расшифровки ботов туда не переносить.
4. После пробного цикла сверить все пять потоков и повторить проверку расхождений на обоих узлах. Срок хранения ограничен 14 последними архивами каждого потока. Проверки восстановления описаны в [регламенте](../../docs/BACKUP_RESTORE_RUNBOOK.md).

- Ежедневный локальный бэкап (`anipulse-backup.timer`, `03:40 UTC`) шифрует архив `AES-256-GCM` ключом `/etc/anipulse/backup.key` (`0440 root:anipulse`) в `/opt/anipulse/backups/anipulse-backup-*.json.gz.enc` (`0600`), исключая все секреты (`auth-secret`, `edge-proxy-secret`, `oauth.json`, `smtp.json`, `yoomoney-*`, `kodik-*`).
- Таймер `anipulse-backup-sync.timer` в 03:55 UTC запускает `/usr/local/sbin/anipulse-backup-sync`. Нужны три непустых архива не старше шести часов. Сначала отправляется журнал удалений, затем изображения и основной снимок. При ошибке любой передачи проверять весь комплект повторно.
- Немецкий приёмник `/usr/local/sbin/anipulse-backup-recv` проверяет имя, размер до 64 МиБ и контрольную сумму каждого файла. Каталог `/opt/anipulse/backups-moscow/` доступен владельцу с правами `0700`, архивы с `0600`.
- Ключ расшифровки `/etc/anipulse/backup.key` **никогда** не копируется на немецкий VPS.

При переносе узла отдельно сверить ключ SSH с доверенным источником для административного доступа и для службы отправки. Проверить наличие исполнимого приёмника и ограничение команды для выделенного ключа. Затем проверить код завершения обеих служб, соответствие архивов и очередной запуск по таймеру по [регламенту](../../docs/BACKUP_RESTORE_RUNBOOK.md).
