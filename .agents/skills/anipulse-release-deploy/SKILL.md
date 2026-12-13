---
name: anipulse-release-deploy
description: >-
  Use this skill when bumping AniPulse versions, building signed Direct or
  RuStore release APKs, deploying server/gateway.js, Caddyfile, anipulse-web, or
  AnimuPuls_TG to production, checking deploy drift, or drafting No-Slop release
  updates for 4PDA, Telegram, RuStore, and Yandex TV.
---

# AniPulse Release, Deployment & Communications Runbook

## 0. Pre-Release Bug & Crash Triage (ALWAYS Run Before Version Bump!)

Before bumping `versionCode` / `versionName` or building release APKs, inspect live user bug reports and crash stack traces stored on `anipulsetv.ru` (`/opt/anipulse/bug-reports.jsonl`):

```powershell
ssh -o BatchMode=yes root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"
```

Review grouped crashes (`topCrashes`) and user messages (`recentUserReports`) — especially any issues on the latest release or Android TV — before shipping the next update.

## 1. Version Check & Four-Manifest Bump (BEFORE Any Build or Post!)

**CRITICAL RULE — NEVER SKIP:**
Before building release APKs or preparing ANY release post (4PDA, Telegram, RuStore, Yandex TV), verify that `versionCode` and `versionName` have already been bumped above the last published release (check `CHANGELOG.md` and `server/app-version.json`). If they still match the previous release, STOP and ask the owner for explicit approval to bump `versionCode + 1` and `versionName` in `app/build.gradle.kts` FIRST.

Whenever bumping the release version (`versionName` / `versionCode`), update **all 4 files together**:
1. `e:\project\project\anime-app\app\build.gradle.kts` (`versionCode` and `versionName` — ask owner approval before modifying `app/build.gradle.kts` per security rules!)
2. `e:\project\project\anime-app\server\app-version.json` (`versionCode`, `versionName`)
3. `e:\project\project\anime-app\server\deploy\app-version.json` (`versionCode`, `versionName`)
4. `e:\project\project\anipulse-web\src\lib\app-meta.ts` (`APP_VERSION`, `APP_UPDATED_DATE`, `APP_UPDATED_LABEL`)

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
.\gradlew.bat testDirectDebugUnitTest lintDirectDebug assembleDirectRelease assembleRustoreRelease
.\gradlew.bat --stop
```

Outputs:
- Site / OTA / 4PDA / Android TV APK: `app\build\outputs\apk\direct\release\AniPulse-<ver>-direct-release.apk`
- RuStore APK (no OTA): `app\build\outputs\apk\rustore\release\AniPulse-<ver>-rustore-release.apk`
  - Auth dry-run check: `python scripts\rustore_publish.py --check-auth`
  - Never pass `--submit` without explicit user confirmation.

## 3. Production Deployment & Post-Deploy Checks

Never edit files directly on the production server — commit to Git first, then roll out from Git (`server/deploy/DEPLOY.md`):
1. **API Gateway (`anime-app/server/gateway.js`)**:
   - Server runs Node 20+ behind Caddy on `127.0.0.1:8090` (`systemd` unit `anipulse-gateway`).
   - Always backup `/opt/anipulse/gateway.js`, validate syntax on a `.js`-suffixed temp copy (`node --check /tmp/gateway-check.js`), restart `anipulse-gateway`, verify HTTP `200` on `/alapi/shikimori/api/genres`, and run `./server/deploy/check-deploy-drift.sh`.
2. **Web (`anipulse-web`)**:
   - Pushing runtime changes on `master` to `origin` runs GitHub Actions `Build and Push Docker Image` (`pnpm run check` + BuildKit GHA cache -> GHCR; pure markdown/skill commits are skipped via `paths-ignore`) and triggers `Deploy to production` (`/usr/local/sbin/app-deploy` + `scripts/check-site.mjs` + `scripts/ping-indexnow.mjs`).
   - Manual live verification anytime: `npm run check:site` in `e:\project\project\anipulse-web`.
3. **Community & Shorts Bot (`AnimuPuls_TG`)**:
   - On the dedicated bot VPS, `/opt/anipulse/AnimuPuls_TG` is a plain directory owned by `anipulse:anipulse` (venv at `/opt/anipulse/AnimuPuls_TG/venv`, secrets at `/etc/anipulse/secrets/` `0600`).
   - Roll out committed changes via `scp` -> `chown anipulse:anipulse` -> `/opt/anipulse/AnimuPuls_TG/venv/bin/python -m py_compile ...` -> `systemctl restart anipulse-bot.service` (verify `anipulse-shorts.timer`, `anipulse-moment.timer`, `anipulse-vk-post.timer` remain active; never print secrets or server IPs).

## 4. Release Distribution & Communications (Strict No-Slop)

*(DTF is banned — do NOT draft or attempt to publish on DTF.)*
Active release channels — always show draft/preview first and **NEVER publish/submit without explicit owner confirmation**:

1. **4PDA Official Topic (`https://4pda.to/forum/index.php?showtopic=1130694`, post `#1`)**:
   - Update version header (`Версия: X.Y.Z (сборка N)`), date, screenshots spoiler (`Скриншоты X.Y.Z`), changelog top block, and `Скачать` link to the fresh signed `AniPulse-X.Y.Z-direct-release.apk`.
   - Move the previous release APK into `Спойлер (Прошлые версии)`.
   - **Attachment hygiene**: ALWAYS delete unreferenced old screenshots from the attachment list before saving, otherwise 4PDA renders a stray «Прикреплённые изображения» block at the bottom of post `#1`.
2. **Telegram Community (`@anipulsetv`, topic `⚡ Обновление`)**:
   - **Closed topic trap**: Topic `⚡ Обновление` is kept closed (`REOPEN TOPIC`) so only admins post. Click `REOPEN TOPIC` BEFORE sending, and click `Close Topic` (`⋮` menu) AFTER both messages finish uploading.
   - **Order & format**: Telegram cannot mix photos and `.apk` in one album. Always send (1) a 4-photo mixed album (Smartphone + Web + Android TV) with caption strictly `<= 1024` chars, followed immediately by (2) `AniPulse-X.Y.Z-direct-release.apk` as a Document (`File`).
   - **Contenteditable trap**: Before pasting/typing caption into Telegram Web `.input-message-input`, always clear with `Control+a` + `Backspace` and assert `innerText.trim().length === 0`, then insert ONCE and assert `length <= 1020` before clicking Send/Save (never double-paste!).
   - **Uploads staging**: `browser_sandbox/uploads/` is wiped at the end of every browser subagent turn — always re-copy all files before resuming a browser subagent that uploads files, and never run two uploading browser subagents concurrently.
3. **RuStore & Rating Reset**:
   - Check if a previous build is still in moderation before submitting. Use `AniPulse-X.Y.Z-rustore-release.apk` (`ENABLE_OTA = false`) via `scripts/rustore_publish.py`.
4. **Яндекс ТВ / YaOS (`https://dialogs.yandex.ru/developer/tv-apps`)**:
   - Store-compliant Android TV APK (`rustoreRelease`, no self-update OTA), Leanback banner & 1920×1080 TV screenshots.
