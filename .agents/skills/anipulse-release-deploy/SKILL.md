---
name: anipulse-release-deploy
description: >-
  Use this skill when bumping AniPulse versions, building signed Direct or
  RuStore release APKs, deploying server/gateway.js, Caddyfile, or anipulse-web
  to production, checking deploy drift, or drafting No-Slop DTF devlogs and
  4PDA topic updates.
---

# AniPulse Release, Deployment & Communications Runbook

## 1. Four-Manifest Version Bump (Atomic Invariant)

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
   - Pushing `master` to `origin` runs GitHub Actions `Build and Push Docker Image` (`pnpm run check` + BuildKit GHA cache -> GHCR) and triggers `Deploy to production` (`/usr/local/sbin/app-deploy` + `scripts/check-site.mjs` + `scripts/ping-indexnow.mjs`).
   - Manual live verification anytime: `npm run check:site` in `e:\project\project\anipulse-web`.

## 4. Release Communications: DTF & 4PDA (Strict No-Slop)

After every significant release, prepare **both** drafts and present them to the user for approval (**NEVER click Publish / Submit automatically**):

1. **DTF Devlog**:
   - First-person developer tone, concrete engineering details (what broke, how it was fixed, real numbers), mixed screenshots across Web Desktop, Android Smartphone, and Android TV.
   - Zero AI clichés ("в современном мире", "рады представить", "новый уровень"), zero marketing fluff, zero emoji bullet lists.
2. **4PDA Official Topic Update**:
   - Structured 4PDA BBCode (`[b]`, `[spoiler=...]`, `[url=...]`), updated version header, concrete bullet changelog, fresh signed `AniPulse-<ver>-direct-release.apk`, and updated Phone/Web/TV screenshots.
