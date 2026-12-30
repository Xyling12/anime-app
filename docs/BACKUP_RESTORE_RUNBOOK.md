# Регламент резервного копирования и учебного восстановления AniPulse (OPS-02)

Документ фиксирует целевые показатели допустимой потери данных (**RPO**) и времени простоя (**RTO**), состав резервных копий API-шлюза `anipulse-gateway`, процедуру изолированного учебного восстановления (`scripts/ops-backup-drill.mjs`) и границы боевого отката.

---

## 1. Целевые показатели RPO и RTO

| Сценарий | Целевой RPO | Целевой RTO | Обоснование и граница |
|---|---|---|---|
| Ежедневный локальный снимок (`anipulse-backup.timer`) | **≤ 24 ч** | — | Запуск каждый день в `03:40 UTC` (`RandomizedDelaySec=120`). Возраст свежей копии на момент плановой проверки не должен превышать 24 ч (с учётом джиттера ≤ 24 ч 05 мин перед следующим окном). |
| Off-site копия на немецком VPS (`anipulse-backup-sync.timer`) | **≤ 24 ч** | — | Отправка последнего `*.json.gz.enc` в `03:55 UTC` по SSH forced-command с проверкой размера и SHA-256 на приёмнике. |
| Автоматизированный шаг восстановления и проверки (учение) | **≤ 24 ч** | **≤ 5 мин (300 с)** | Дешифровка, валидация, распаковка, запуск `gateway.js` и HTTP-сверка агрегатов (`scripts/ops-backup-drill.mjs`). На архиве ~2,3 МиБ занимает ~1–2 с. |
| Локальное восстановление данных на Moscow VPS (повреждение JSON / ошибка релиза) | **≤ 24 ч** | **≤ 15 мин** | Остановка `anipulse-gateway`, снимок текущего состояния, восстановление из `/opt/anipulse/backups/*.json.gz.enc`, старт сервиса, проверка `qa-canary.mjs --read-only`. |
| Аварийное восстановление с нуля на новый VPS из off-site копии в Германии | **≤ 24 ч** | **≤ 60 мин** | Доставка зашифрованного архива из Германии (`/opt/anipulse/backups-moscow/`), восстановление кода из Git, ввод офлайн-копии ключа `/etc/anipulse/backup.key` и секретов, старт шлюза и веб-контейнера. |

> **Критическая зависимость off-site DR:** ключ шифрования `/etc/anipulse/backup.key` (`0440 root:anipulse`, 32 байта) намеренно **не копируется на немецкий VPS**. Владелец обязан хранить офлайн-копию этого ключа и операционных секретов в зашифрованном локальном хранилище вне Git — без него расшифровка архивов из Германии невозможна.

---

## 2. Инвентарь резервного копирования

- **Генератор и формат:** `server/backup.js`, сжатый JSON-бандл с аутентифицированным шифрованием **AES-256-GCM** в UTC с секундами (`anipulse-backup-YYYY-MM-DD_HH-MM-SS.json.gz.enc`, при коллизии в секунду `+4 hex`, временный `.tmp.<pid>`, права `0600`). Перед чтением файлов выполняется loopback pre-backup flush (`POST /alapi/internal/flush`, защищённый `.gateway-flush.token`, проверкой прокси-заголовков и блоком `respond 403` в Moscow `Caddyfile`).
- **Обязательные зашифрованные потоки в дополнение к основному снимку**
  - `anipulse-deletions-YYYY-MM-DD_HH-MM-SS.jsonl.gz.enc` — зашифрованная копия append-only журнала удалений `/var/lib/anipulse/account-deletions.jsonl` (цепочка `eventSeq`/`prevHash`, проверка неубывания при создании снимка);
  - `anipulse-avatars-YYYY-MM-DD_HH-MM-SS.tar.gz.enc` — отдельный бинарный POSIX ustar-поток загруженных аватаров/баннеров (`backup.js --backup-avatars` / `--restore-avatars`, строго вне JSON-бандла, с replay удалений);
  - **Обратный поток ботов с DE VPS (`AnimuPuls_TG`):** `anipulse-bot-backup.{service,timer}` (`PrivateNetwork=true`, `04:15 UTC`) + `anipulse-bot-backup-sync.{service,timer}` (`04:25 UTC`) → приёмник `server/deploy/anipulse-bot-backup-recv.sh` на Moscow VPS (`/opt/anipulse/backups-bots-de/`, `anipulse-bots-*.tar.gz.enc` и `anipulse-bot-unsub-*.jsonl.gz.enc`, ротация 14, без ключа расшифровки `bot-backup.key` на Москве).
- **Локальное хранилище (Moscow VPS):** `/opt/anipulse/backups/`, раздельная ротация `MAX_BACKUPS = 14` последних архивов для каждого потока.
- **Off-site хранилище (Германия):** `/opt/anipulse/backups-moscow/`, приёмник `anipulse-backup-recv.sh`, ограничение 64 МБ, раздельная ротация 14 последних архивов по каждому из 3 префиксов (`backup`/`deletions`/`avatars`).
- Перед отправкой нужны три свежих непустых архива возрастом до шести часов. Сначала передаются журнал и изображения, затем основной архив. Отсутствие `users.json`, ошибка чтения данных, незаконченная запись платежа или пропажа рабочего журнала останавливают создание основного снимка. Сверить результаты обеих служб, размер и время каждого потока.
- **Белый список включаемых файлов (`INCLUDED_DATA_FILES`, 19 позиций):**
  `users.json`, `sync.json`, `donations.json`, `ratings.json`, `comments.json`, `notifications.json`, `blocks.json`, `reports.json`, `analytics.json`, `announcements.json`, `feature-votes.json`, `bug-reports.jsonl`, `admin-audit.jsonl`, `admin-audit.jsonl.1`, `tg-revocations.json`, `chat.json`, `dms.json`, `friends.json`, `legal.json`. *(Автоочистка по срокам для `admin-audit.jsonl(.1)` не включается без утверждения сроков; `chat/dms/friends` сохраняются без возврата `410`-функций.)*
- **Намеренно исключены из архива (`EXCLUDED_FILES`):**
  - операционные секреты: `auth-secret`, `smtp.json`, `oauth.json`, `kodik-token`, `kodik-proxy`, `bugreport.json`, `tg-notify.json`, `edge-proxy-secret`, `tg-bridge-secret`, `yoomoney-secret`, `yoomoney-receiver`;
  - эфемерные и служебные состояния: `oauth-state.json`, `revoked-tokens.json`, `.gateway-flush.token`, `account-deletions.jsonl`, `registration-paused.flag`;
  - бинарные пользовательские изображения `/opt/anipulse/avatars/` (резервируются отдельным потоком `anipulse-avatars-*.tar.gz.enc`).

---

## 3. Процедура изолированного учебного восстановления

Учебное восстановление выполняется инструментом `scripts/ops-backup-drill.mjs` с периодичностью не реже **1 раза в месяц** и перед крупными изменениями хранилища данных.

### Гарантии изоляции (обязательные)

- Работа ведётся строго во временной песочнице внутри `os.tmpdir()` (`chmod 0700`); исходный архив и `/opt/anipulse/` открываются только на чтение.
- Дочерний `server/gateway.js` запускается на эфемерном порту `127.0.0.1:<freePort>` с минимальным белым списком ENV:
  - `SMTP`, `OAuth`, `Telegram/Edge relay`, `VK`, `Kodik`, `YOOMONEY_SECRET` — отключены;
  - `YOOMONEY_RECEIVER` переопределён заглушкой `DISABLED_DRILL_SANDBOX`;
  - проверка до старта отклоняет песочницу при наличии любого файла из `EXCLUDED_FILES`.
- Выполняются только read-only `GET` запросы на loopback (`127.0.0.1`); **ноль** внешних уведомлений, писем, пушей и платежей.
- По завершении (включая ветку ошибки) процесс шлюза останавливается, временная песочница удаляется, и инструмент проверяет `remainingTempFiles === 0`.

### Запуск на синтетической фикстуре (локально)

```powershell
Set-Location e:\project\project\anime-app
node --test server/tests/ops-backup-drill.test.js
```

### Запуск на реальной копии в изолированном `/tmp` на Moscow VPS

Копия и ключ не покидают Moscow VPS; на локальную машину и в отчёт возвращаются только обезличенные числовые агрегаты:

```bash
WORK=$(mktemp -d /tmp/anipulse-drill-runner-XXXXXX)
trap 'rm -rf "$WORK"' EXIT
mkdir -m 700 "$WORK/sandbox"
# Передать scripts/ops-backup-drill.mjs в "$WORK/ops-backup-drill.mjs" (0600)
node "$WORK/ops-backup-drill.mjs" \
  --source /opt/anipulse/backups \
  --key-file /etc/anipulse/backup.key \
  --server-dir /opt/anipulse \
  --rpo-hours 24 \
  --rto-sec 300 \
  --tmp-dir "$WORK/sandbox"
```

Для машиночитаемого вывода добавить флаг `--json`.

---

## 4. Чек-лист приёмки учения

- [ ] Таймеры `anipulse-backup.timer` и `anipulse-backup-sync.timer` активны. Проверены результаты именно `anipulse-backup.service` и `anipulse-backup-sync.service` за последнее плановое окно. Обе службы завершились с `Result=success` и `ExecMainStatus=0`.
- [ ] После переезда отдельно проверены SSH-доверие со стороны отправителя, наличие и исполнимость `/usr/local/sbin/anipulse-backup-recv` на немецком узле и привязка получателя к штатной команде. Доступ администратора со своего компьютера сам по себе доставку не подтверждает.
- [ ] На обоих узлах найдена одна и та же свежая зашифрованная копия. Сверены размер и контрольная сумма. Возраст проверен по времени создания снимка, а не только по дате переноса файла.
- [ ] Архив прошёл `verifyBackup` (AES-256-GCM auth tag, gzip, валидный JSON/JSONL, 0 запрещённых файлов).
- [ ] Возраст копии `backupAge.ageHours <= 24` (**RPO PASS**).
- [ ] Длительность восстановления + старта шлюза + HTTP-сверки `totalRestoreDurationMs <= 300000` (**RTO PASS**).
- [ ] `isolation.ok === true`, в ответе `/alapi/donate/config` подтверждён `yoomoneyReceiver === "DISABLED_DRILL_SANDBOX"`.
- [ ] Сверка агрегатов между файлами и HTTP-ответами шлюза: `failedChecks === 0` (пользователи, sync-слоты/прогресс/избранное, аналитика, донаты, рейтинги, комментарии, целостность `bug-reports.jsonl`).
- [ ] `cleanup.ok === true`, `sandboxRemoved === true`, `remainingTempFiles === 0`, в `/tmp` нет остатков `anipulse-*drill*`.
- [ ] Боевой `anipulse-gateway.service` не перезапускался (`ActiveEnterTimestamp` не изменился).
- [ ] В отчёт учения (`qa-report/ops02-backup-drill-YYYY-MM-DD.md`, вне Git) не попали email, ники, токены, секреты и IP-адреса.

---

## 5. Границы боевого восстановления и отката

Боевое восстановление выполняется только после явного решения владельца и не автоматизируется учебным скриптом. Полный регламент реагирования на инциденты (включая оценку простоя и восстановление DE VPS) — в [INCIDENT_RESPONSE_RUNBOOK.md](INCIDENT_RESPONSE_RUNBOOK.md).

1. **Перед перезаписью данных:** остановить `anipulse-gateway.service` (и таймеры бэкапов) и сохранить аварийную копию текущего каталога `/opt/anipulse/*.json*` и `/var/lib/anipulse/account-deletions.jsonl` в отдельную папку `/opt/anipulse/backups/pre-restore-<timestamp>/` (`0700`), чтобы сохранить возможность отката.
   - При повреждении старой базы не продолжать поверх неё. После сохранения исходных файлов подготовить чистый каталог восстановления с правами `anipulse` и исправный экземпляр кода. Старые очереди хранить отдельно до сверки. Указать фактический каталог данных во всех командах вместо `/opt/anipulse`, сохранить остановку служб, установить проверенные данные в рабочие пути только после сверки. Сопоставить прежнюю границу номеров с внешними данными. Регистрацию не разрешать по одному новому снимку.
2. **Проверка архива до записи:** прогнать `node /opt/anipulse/backup.js --verify <archive> --key-file /etc/anipulse/backup.key` и при необходимости изолированный осмотр `--inspect <archive> --out-dir /tmp/...` или учение `ops-backup-drill.mjs`.
3. **Восстановление с повторным применением удалений.** Все команды записи выполнять от имени `anipulse` при остановленных службах. Подставить проверенные значения вместо угловых скобок. Рабочий журнал указывать явно даже при восстановлении из зашифрованного архива.
   - Выполнить `node /opt/anipulse/backup.js --restore <archive> --out-dir /opt/anipulse --key-file /etc/anipulse/backup.key --deletion-journal <journal> --out-deletion-journal /var/lib/anipulse/account-deletions.jsonl --expected-deletion-tip <seq>:<hash>`. Альтернатива последнему параметру при документальном подтверждении полноты владельцем — `--confirm-deletions-complete-as-of <ISO-8601-UTC>`. Время не может предшествовать последнему удалению или находиться в будущем.
   - При сбое `restoring: true` запрещает снятие паузы. Устранить причину, повторить полное восстановление. Сохранить паузу регистрации до сверки номеров, включая прежнюю границу, журнал и `registration-paused.flag`. Старые сеансы аннулируются по умолчанию.
   - Восстановить изображения командой `node /opt/anipulse/backup.js --restore-avatars <avatars-archive> --out-dir /opt/anipulse --key-file /etc/anipulse/backup.key --deletion-journal <journal> --out-deletion-journal /var/lib/anipulse/account-deletions.jsonl --expected-deletion-tip <seq>:<hash>`. Сверить исключение удалённых пользователей.
   - Проверить владельца и доступ службы ко всем восстановленным файлам. Проверить очередь отзывов, не возобновлять рассылки без сверки привязок на дату удаления и последних отписок. Сверить платежи за весь интервал создания снимка и до остановки сервиса. После подтверждения владельцем выполнить `node /opt/anipulse/backup.js --confirm-seq <N> --data-dir /opt/anipulse --out-deletion-journal /var/lib/anipulse/account-deletions.jsonl`.
   - при восстановлении без актуального `revoked-tokens.json` ротировать `/opt/anipulse/auth-secret` и очистить `revoked-tokens.json`.
4. **Запуск и верификация:**
   - `systemctl start anipulse-gateway && systemctl is-active anipulse-gateway`;
   - проверить отсутствие ошибок в `journalctl -u anipulse-gateway -n 40 --no-pager`;
   - сверить расхождения: `HOST=anipulsetv.ru ./server/deploy/check-deploy-drift.sh`;
   - выполнить read-only канарейку: `node scripts/qa-canary.mjs --read-only`.
5. **Критерий отмены (откат):** если после старта `anipulse-gateway` возвращает 5xx, не загружает хранилища или агрегаты критически расходятся — остановить сервис, вернуть файлы из `pre-restore-<timestamp>/` и снова запустить `anipulse-gateway`.
