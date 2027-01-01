---
name: anipulse-release-deploy
description: >-
  Use this skill when bumping AniPulse versions, building signed Direct or
  RuStore release APKs, deploying server modules, Caddyfile, DE edge mirror/HLS
  relay, anipulse-web, or AnimuPuls_TG to production, checking deploy drift, or
  drafting No-Slop release updates for 4PDA, Telegram, RuStore, and Yandex TV.
---

# AniPulse Release, Deployment & Communications Runbook

Перед работой открой [актуальные ограничения](../../../docs/STABILIZATION.md) и [критерии Q8](../../../docs/QUALITY_PLAN.md). При паузе APK не меняй версии, не запускай Gradle, сборку, установку и публикацию приложения. Подготовка плана не разрешает выкладку. Для каждого канала фиксируй доступную версию, заявку, дату проверки и подтверждение после выпуска. Для узла DE сохрани исторические имена переменных и скриптов с NL.

## 0. Pre-Release Bug & Crash Triage (ALWAYS Run Before Version Bump!)

Before bumping `versionCode` / `versionName` or building release APKs, inspect live user bug reports and crash stack traces stored on `anipulsetv.ru` (`/opt/anipulse/bug-reports.jsonl`):

```powershell
ssh -o BatchMode=yes root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"
```

Review grouped crashes (`topCrashes`) and user messages (`recentUserReports`) — especially any issues on the latest release or Android TV — before shipping the next update.

## 1. Version Check & Five-Manifest Bump (BEFORE Any Build or Post!)

Отдельно проверь актуальные версии и статусы заявок RuStore и Яндекс ТВ по кабинетам на дату проверки. Пять манифестов описывают код. Для каждого канала запиши доступную версию, ожидаемую версию и факт проверки обновления поверх старой установки. При отсутствии метки источника оставь «неизвестно». См. [план стабилизации](../../../docs/STABILIZATION.md).

**CRITICAL RULE — NEVER SKIP:**
Before building release APKs or preparing ANY release post (4PDA, Telegram, RuStore, Yandex TV), verify that `versionCode` and `versionName` have already been bumped above the last published release (check `CHANGELOG.md` and `server/app-version.json`). If they still match the previous release, STOP and ask the owner for explicit approval to bump `versionCode + 1` and `versionName` in `app/build.gradle.kts` FIRST.

Whenever bumping the release version (`versionName` / `versionCode`), update **all 5 files together**:
1. `e:\project\project\anime-app\app\build.gradle.kts` (`versionCode` and `versionName` — ask owner approval before modifying `app/build.gradle.kts` per security rules!)
2. `e:\project\project\anime-app\server\app-version.json` (`versionCode`, `versionName`)
3. `e:\project\project\anime-app\server\deploy\app-version.json` (`versionCode`, `versionName`)
4. `e:\project\project\anime-app\server\package.json` (`version`)
5. `e:\project\project\anipulse-web\src\lib\app-meta.ts` (`APP_VERSION`, `APP_UPDATED_DATE`, `APP_UPDATED_LABEL`)

Also update user-facing changelogs in **No-Slop** Russian:
- `e:\project\project\anime-app\CHANGELOG.md`
- `e:\project\project\anipulse-web\src\app\changelog\page.tsx`
- `e:\project\project\anipulse-web\WEB_DEVLOG.md`

Verify sync immediately via:
`powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunTests`

## 2. Building Signed Release APKs (`direct` & `rustore`)

Signing credentials are auto-loaded by Gradle from `C:\Users\user\.secrets\anipulse\keystore.properties` (never read, print, or log `.secrets` files; ensure `RELEASE_CERT_SHA256` is active).

```powershell
Set-Location e:\project\project\anime-app
.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" testDirectDebugUnitTest; if ($LASTEXITCODE -ne 0) { .\gradlew.bat --stop; exit $LASTEXITCODE }
.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" testRustoreDebugUnitTest; if ($LASTEXITCODE -ne 0) { .\gradlew.bat --stop; exit $LASTEXITCODE }
.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" lintDirectDebug; if ($LASTEXITCODE -ne 0) { .\gradlew.bat --stop; exit $LASTEXITCODE }
.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" assembleDirectRelease; if ($LASTEXITCODE -ne 0) { .\gradlew.bat --stop; exit $LASTEXITCODE }
.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" assembleRustoreRelease; $rc = $LASTEXITCODE
.\gradlew.bat --stop; exit $rc
```

*(Running all 4 Kotlin targets in one parallel Gradle invocation can hit `GC overhead limit exceeded` inside the Kotlin daemon on Windows — always run them sequentially with `--max-workers=1`.)*

If free Windows virtual commit memory is tight (`< 6 GB`), run `assembleDirectRelease` and `assembleRustoreRelease` sequentially with capped JVM memory instead of the default daemon:

```powershell
.\gradlew.bat --no-daemon --max-workers=1 "-Dorg.gradle.jvmargs=-Xmx1792m -XX:MaxMetaspaceSize=512m" "-Dkotlin.daemon.jvm.options=-Xmx1024m" assembleDirectRelease
.\gradlew.bat --no-daemon --max-workers=1 "-Dorg.gradle.jvmargs=-Xmx1792m -XX:MaxMetaspaceSize=512m" "-Dkotlin.daemon.jvm.options=-Xmx1024m" assembleRustoreRelease
```

Outputs:
- Site / OTA / 4PDA / Android TV APK: `app\build\outputs\apk\direct\release\AniPulse-<ver>-direct-release.apk`
- RuStore & Yandex TV APK (no OTA): `app\build\outputs\apk\rustore\release\AniPulse-<ver>-rustore-release.apk`
  - Auth / status checks: `python scripts\rustore_publish.py --check-auth` and `python scripts\rustore_publish.py --list`
  - Replace stale draft & upload: pass `--replace-draft` (never pass `--submit` without explicit user confirmation).

## 3. Production Deployment & Post-Deploy Checks (`server/deploy/DEPLOY.md`)

Never edit files directly on production servers — commit to Git first, roll out from Git, and verify `0` drift across all tracked files on both servers via `server/deploy/check-deploy-drift.sh` (never print secrets or infrastructure IPs):

1. **Moscow API Gateway & Daily Backups (`anipulsetv.ru`, `127.0.0.1:8090`, `MemoryMax=512M`)**:
   - Modules in `/opt/anipulse/` (25 server modules synchronized with `server/deploy/DEPLOY.md`, `anipulse-gateway.security.conf`, `check-deploy-drift.sh`, and `docs/PRODUCT_INVENTORY.md`): `gateway.js`, `account-deletion.js`, `proxy-security.js`, `analytics-store.js`, `playback-telemetry.js`, `anilibria-match.js`, `backup.js`, `bug-report-store.js`, `data-retention.js`, `donate.js`, `donate-funnel.js`, `watch-party.js`, `wave3.js`, `sync-durability.js`, `hls-sign.js`, `kodik-check.js`, `kodik-decode.js`, `kodik-dubs.js`, `kodik-redirect.js`, `upstream-throttle.js`, `legal-pages.js`, `moderation-filters.js`, `tv-auth.js`, `upstream-http.js`, `stats-and-ranking.js`, and `app-version.json` (plus `AniPulse-vX.Y.Z.apk` for `/alapi/apk`).
   - **DE-first backup rollout order**: deploy updated `server/deploy/anipulse-backup-recv.sh` (UTC+seconds, `backup`/`deletions`/`avatars` streams) to DE VPS **before** rolling out `backup.js`/`anipulse-backup.service`/`anipulse-backup-sync.sh` to Moscow VPS; deploy `server/deploy/anipulse-bot-backup-recv.sh` to Moscow VPS **before** enabling DE `anipulse-bot-backup*.timer`.
   - Stage `.js` files with `.js` suffix (`node --check` fails with `ERR_UNKNOWN_FILE_EXTENSION` on `.js.new`), backup `gateway.js`, `install -o anipulse -g anipulse -m 0644`, restart `anipulse-gateway`, and confirm `anipulse-gateway`, `anipulse-backup.timer` (`03:40 UTC`), `anipulse-backup-sync.timer` (`03:55 UTC`), `anipulse-build-gc.timer`, and `caddy` are `active`.
   - When deploying Moscow `Caddyfile`, keep `handle /alapi/internal/flush { respond 403 }` before `handle /alapi/*`, substitute `<SERVER_IP_DASHED>.sslip.io` with the live host's sslip domain before `caddy validate`, and verify co-hosted sites remain up.
   - For disaster recovery and incident response, follow [BACKUP_RESTORE_RUNBOOK.md](../../../docs/BACKUP_RESTORE_RUNBOOK.md) and [INCIDENT_RESPONSE_RUNBOOK.md](../../../docs/INCIDENT_RESPONSE_RUNBOOK.md) (STOP-gate on deletion journal tip + `registration-paused.flag` / `--confirm-seq`).
2. **DE Edge Mirror & Signed HLS/Telegram Relay (`anipulsetv.duckdns.org:8443`)**:
   - **CRITICAL SAFETY RULE**: Port `:443` on DE VPS belongs to `xray`. **NEVER stop/modify `xray` or change Caddy from `https_port 8443` to `443`.**
   - `anipulse-hls-relay.service` (`127.0.0.1:8095`, `MemoryMax=128M`) runs `/opt/anipulse-relay/{hls-relay.js,hls-sign.js,proxy-security.js}` for HMAC-signed `/hls/*` Kodik streaming and `X-Anipulse-Edge-Secret`-authenticated `/internal/tg-notify` owner alerts.
   - Caddy imports `/etc/caddy/anipulse-edge-secret.caddy` (`0600`) and runs without `--environ` so secrets never leak to `journalctl`.
3. **Web (`anipulse-web`)**:
   - GitHub Actions auto-triggers are disabled on the private `anipulse-web` repo. Deploy locally from Windows via `powershell -ExecutionPolicy Bypass -File e:\project\project\anipulse-web\scripts\deploy_moscow.ps1` (or `pnpm run deploy:moscow`; preview with `-DryRun`): it runs `pnpm run check`, `node --test scripts/cache-prune.test.mjs`, and `pnpm audit --prod --audit-level high`, builds the Docker image gently on Moscow VPS under `/run/app-deploy.lock`, waits for `running healthy`, checks `HTTP 200` on `anipulsetv.ru` and `abonentcontrol.ru`, runs `pnpm run check:site`, and calls `scripts/ping-indexnow.mjs`.
   - Manual live check: `pnpm run check:site` in `e:\project\project\anipulse-web`.
4. **Community & Shorts Bot (`AnimuPuls_TG` on DE VPS)**:
   - `/opt/anipulse/AnimuPuls_TG` (`anipulse:anipulse`, venv `/opt/anipulse/AnimuPuls_TG/venv`, secrets `/etc/anipulse/secrets/` `0600`).
   - Roll out via `powershell -ExecutionPolicy Bypass -File e:\project\project\AnimuPuls_TG\scripts\deploy_nl_vps.ps1` (runs local `preflight.ps1 -StrictUx -StrictVk`, excludes `data/` and `logs/` on `tar` extraction to prevent SQLite `readonly` ownership bugs, verifies server `compileall` + `--strict-ux` + `--strict-vk`, restarts `anipulse-bot.service` and `anipulse-vk-bot.service`, asserts `anipulse-bot`, `anipulse-vk-bot`, `xray`, `caddy`, `anipulse-hls-relay` are all `active`, checks journal for zero tracebacks, and verifies DE mirror `HTTP 200`).
5. **Mandatory Drift Verification**:
   - Перед выкладкой и после неё выполни `check-deploy-drift.sh` для основного узла и DE (`NL_HOST`). Сверь состав проверенных файлов с текущим списком поставки. Требуются ноль расхождений и отсутствие пропущенных обязательных проверок.

## 4. Release Distribution & Communications (Strict No-Slop)

*(DTF is banned — do NOT draft or attempt to publish on DTF.)*
Active release channels — always show draft/preview first and **NEVER publish/submit without explicit owner confirmation**:

1. **4PDA Official Topic (`https://4pda.to/forum/index.php?showtopic=1130694`, post `#1`)**:
   - Update version header (`Версия: X.Y.Z (сборка N)`), date, screenshots spoiler (`Скриншоты X.Y.Z`), changelog top block, and `Скачать` link to the fresh signed `AniPulse-X.Y.Z-direct-release.apk`.
   - Move the previous release APK into `Спойлер (Прошлые версии)`.
   - **Attachment hygiene**: ALWAYS delete unreferenced old screenshots from the attachment list before saving, otherwise 4PDA renders a stray «Прикреплённые изображения» block at the bottom of post `#1`.
2. **Telegram Community (`@anipulsetv`, topic `⚡ Обновление`, `thread_id = 470`)**:
   - **Primary (fast & reliable — Bot API)**: Use `AnimuPuls_TG/scripts/publish_release.py` on the DE VPS (`/opt/anipulse/AnimuPuls_TG/scripts/publish_release.py`, supports APK up to `50 MB`, HTML caption `<= 1024` chars). Run `--dry-run` first, then `--publish`: the script automatically calls `reopen_forum_topic`, uploads the signed APK with caption via `send_document`, and always calls `close_forum_topic` in `finally:` so topic `#470` stays closed afterwards.
   - **Fallback (Telegram Web only if a mixed photo album is needed)**: Click `REOPEN TOPIC` before sending, clear `.input-message-input` with `Control+a` + `Backspace`, send caption `<= 1020` chars and APK separately, then click `Close Topic` (`⋮` menu). Remember `browser_sandbox/uploads/` is wiped on cross-domain navigation and turn exit.
3. **RuStore (`scripts/rustore_publish.py`)**:
   - Check version statuses first (`--list`): RuStore blocks creating a new draft while a previous `versionId` is still in `MODERATION`. Once clear, upload `AniPulse-X.Y.Z-rustore-release.apk` (`ENABLE_OTA = false`) with `--whats-new-file` (and optionally `--short-description-file` / `--full-description-file` from `docs/RUSTORE_ASO.md`).
   - **Rule 6.4 Moderation Guardrail**: NEVER mention `VPN`, `прокси`, `резервное зеркало`, `обход блокировок`, `Telegram`, `YouTube`, `Instagram`, `Discord` in RuStore `whatsNew`, `shortDescription`, `fullDescription`, or developer review replies (`rustore_publish.py` automatically blocks risky terms before sending to API; use `--list-reviews` and `--reply-comment-id` to manage user reviews via API).
4. **Яндекс ТВ / YaOS (`https://dialogs.yandex.ru/developer/tv-apps`)**:
   - Upload store-compliant `AniPulse-X.Y.Z-rustore-release.apk` (`minSdk = 26`, no self-update OTA), Leanback banner & `1920×1080` TV screenshots.
   - **Field limits & rollout timing**: `Короткое описание` is strictly `<= 60` chars, `Описание` `<= 4000` chars. After clicking «Опубликовать» on an approved version, wait **7–9 minutes** until `deployCompleted` (`Опубликованная версия` updates) before clicking «Изменить» for the next draft. When uploading APKs via built-in `webview_browser`, stage the APK in the **parent** conversation's `browser_sandbox/uploads/` on a single-domain turn (never switch domains between staging and upload).
