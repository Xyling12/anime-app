# Agent instructions

## Security-protected files (DO NOT MODIFY without explicit owner approval)

See [`CLAUDE.md`](CLAUDE.md) and [`docs/ANDROID_SECURITY.md`](docs/ANDROID_SECURITY.md) for threat model details. Never modify any of the following without asking the owner first:

- `app/src/main/java/com/anipulse/app/data/SettingsStore.kt` (`EncryptedSharedPreferences`, Base64 SQLCipher password)
- `app/src/main/java/com/anipulse/app/data/db/AppDatabase.kt` (SQLCipher encryption under Room)
- `app/src/main/java/com/anipulse/app/data/db/DatabaseKey.kt` (migration of unencrypted DBs on upgrade)
- `app/src/main/java/com/anipulse/app/data/AppIntegrity.kt`, `AnimeLibApp.kt`, `MainActivity.kt` (APK signature integrity checks)
- `app/src/main/res/xml/network_security_config.xml` and `app/src/main/AndroidManifest.xml` (`allowBackup=false`, `dataExtractionRules`, TLS config)
- `app/proguard-rules.pro` (`Log.v/d/i` stripping in release)
- `app/build.gradle.kts` (`abiFilters` ARM-only in release, signing & `RELEASE_CERT_SHA256`)

## Secret-handling rules

- Never print, commit, upload, paste into chat, or log any password, keystore credential, private key, access token, cookie, OAuth secret, database key, or infrastructure IP.
- Store operational secrets only outside project directories under `~/.secrets/` (e.g., `~/.secrets/anipulse/keystore.properties`).
- Never commit unpatched vulnerability audit reports (`SECURITY_AUDIT_*.md` is gitignored and blocked by `.githooks/pre-commit`).
- Inspect `git diff --cached` and run `.githooks/pre-commit` before committing.

## Cross-platform parity & Ad-Free monetization (Android / Android TV <-> Web)

- AniPulse is a unified product across Android / Android TV (`e:\project\project\anime-app`) and Web (`e:\project\project\anipulse-web`).
- **Strict Ad-Free & Voluntary Patronage**: Never integrate third-party video pre-rolls/mid-rolls, banner networks, popunders, or paywalls blocking core anime viewing/quality. Monetization relies exclusively on voluntary donations, transparent server funding goals, and cosmetic/community supporter perks (while strictly complying with RuStore and Yandex TV store policies in `rustoreRelease`).
- Implement user-facing features, filters, player settings, profile controls, supporter badges/frames, avatars/badges, and legal links symmetrically across both codebases (except platform-native capabilities like offline downloads, PiP, home widgets, or TV D-pad focus / TV QR-code donation sheet).
- Keep section names (`Главная`, `Каталог`, `Эфир`, `Моё`, `Профиль`), filter labels, and rating badges consistent across platforms.

## Build, Infrastructure & QA conventions

- Product flavors: `direct` (OTA self-update enabled) and `rustore` (store-compliant, OTA disabled).
- **Dual-VPS topology & NL `xray` safety**: Production consists of the primary Moscow VPS (`anipulsetv.ru`: Docker web `:8091`, `anipulse-gateway` `:8090` with `MemoryMax=512M`, `anipulse-backup.timer`, Caddy `:80`/`:443`) and the Netherlands Edge/Bot VPS (`anipulsetv.duckdns.org:8443`: Caddy `:80`/`:8443`, `anipulse-hls-relay` `:8095`, `AnimuPuls_TG`). **NEVER stop, alter, or bind port `:443` on the NL VPS** (`xray` owns `:443`). Always verify zero drift via `server/deploy/check-deploy-drift.sh` before and after server rollouts.
- **Bug & crash triage rule**: Before starting a bug-fix cycle, planning a new feature wave, or preparing any new release (`versionCode` bump), ALWAYS inspect live server crash & user bug reports first via `ssh root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"` (stored in `/opt/anipulse/bug-reports.jsonl`, no email access needed) and prioritize any recurring crashes or TV/mobile UX regressions on the latest release.
- Verify changes with `./gradlew testDirectDebugUnitTest` and `node --test "server/tests/*.test.js"`, or run the unified preflight check: `powershell -ExecutionPolicy Bypass -File scripts\preflight.ps1` (add `-RunSecurity` for security guardrails / `scripts\security-check.ps1 -RemoteStat` for VPS file permissions, `-RunAuditBaseline` / `scripts\audit-baseline.ps1 -Remote` for monolith/hygiene/contract/DNS telemetry, and `-RunTests` for the full sequential suite).
- **Global QA контур (`docs/GLOBAL_QA_SPEC.md`)**: Run stateful Web/Android E2E tests strictly against an isolated local `gateway.js` sandbox (`ANIPULSE_DATA_DIR` in `os.tmpdir()`) and read-only live stream/mirror checks via `qa-canary.mjs`; keep all test reports (`qa-report/`, `android-qa-artifacts/`) outside Git.
- Keep release versions synchronized across all 5 manifests: `app/build.gradle.kts` (`versionCode` + `versionName`), `server/app-version.json`, `server/deploy/app-version.json`, `server/package.json` (`version`), and `../anipulse-web/src/lib/app-meta.ts` (`APP_VERSION`).
- Keep LF (`\n`) line endings on `.githooks/*` and all Linux configs/units under `server/deploy/` (`*.sh`, `*.conf`, `*.service`, `*.timer`, `*Caddyfile*`).
- On Windows, run Gradle builds and Next.js (`next build`) **sequentially**, and run `.\gradlew.bat --stop` after Gradle tasks to conserve virtual commit memory.
- When testing on physical Android TV devices where a signed release is installed, build `assembleDirectRelease` and upgrade with `adb install -r` to preserve user data and test R8/minified code (never run `wm size`, `wm density`, or `adb uninstall` on physical TV).

## Стабилизация после аудита

- Текущая очередь, условия приёмки и передача между сессиями находятся в [docs/STABILIZATION.md](docs/STABILIZATION.md). Для продолжения используй [anipulse-stabilization](.agents/skills/anipulse-stabilization/SKILL.md).
- Из корня anime-app запускай `node scripts/stabilize.mjs check` для стартовой проверки и `node scripts/stabilize.mjs verify` для локального прогона перед объединением работ. Проверки отдельных сред и релиза перечислены в плане. При работе с боевыми данными для канарейки указывай `--read-only`.
- У каждого исправления должны быть воспроизведение, проверка после изменения и явная граница между локальным результатом, публикацией и результатом у пользователей. Временные материалы, внутренние метрики и выгрузки остаются вне Git.

## Ecosystem roadmap & workspace skills

- Unified roadmap & architecture overview: [`docs/ECOSYSTEM_AND_ROADMAP.md`](docs/ECOSYSTEM_AND_ROADMAP.md).
- Read on-demand workspace skills before multi-step work:
  - `anipulse-parity` (`../anipulse-web/.agents/skills/anipulse-parity/SKILL.md`) — cross-platform UI/API parity map & Obsidian Cinema tokens.
  - `anipulse-qa-devices` (`.agents/skills/anipulse-qa-devices/SKILL.md`) — Windows memory discipline, BlueStacks phone/tablet & physical Android TV QA.
  - `anipulse-release-deploy` (`.agents/skills/anipulse-release-deploy/SKILL.md`) — version bump, RuStore/OTA release, gateway/web/bot rollout & 4PDA/Telegram/RuStore/Яндекс ТВ releases.
  - `anipulse-security` (`.agents/skills/anipulse-security/SKILL.md`) — cross-repo auth/OAuth/CSRF/SSRF/HLS/systemd/CI security invariants & hardening verification.
  - `anipulse-full-audit` (`.agents/skills/anipulse-full-audit/SKILL.md`) — 12-block ecosystem audit plan (`docs/FULL_AUDIT_PLAN.md`), monolith refactoring guardrails (`ReadOnlyPaths` + drift sync), and baseline telemetry.
  - `anipulse-tg-ops` (`../AnimuPuls_TG/.agents/skills/anipulse-tg-ops/SKILL.md`) — Telegram forum bot, VK autopost & Shorts automation.

## Response language & release communications

- Think and reason in English to save tokens; write all user-facing replies, plans, and summaries in Russian.
- Comments, commit messages, and UI strings are in Russian; code identifiers are in English.
- Active release channels: **4PDA** (`showtopic=1130694`), **Telegram** (`@anipulsetv`, topic `⚡ Обновление`), **RuStore**, and **Яндекс ТВ** (`dialogs.yandex.ru/developer/tv-apps`). *(DTF is banned — skip DTF.)*
- Always verify `versionCode` / `versionName` bump BEFORE building release APKs or drafting posts; write release notes in strict **No-Slop** Russian and show a preview before publishing.
