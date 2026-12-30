---
name: anipulse-full-audit
description: >-
  Use for Q1 product inventory, multi-block quality audits, architecture
  review, monolith refactoring, API contract verification, asset/hygiene cleanup,
  or pre-audit pipeline setup across the entire AniPulse ecosystem (anipulse-web,
  anime-app, AnimuPuls_TG, Moscow/DE VPS, DNS/SMTP, Docker, and CI/CD).
---

# AniPulse 12-Block Deep Audit & Safe Refactoring Runbook

[12 блоков аудита](../../../docs/FULL_AUDIT_PLAN.md) задают области проверки. Порядок и условия приёмки смотри в [программе Q1–Q8](../../../docs/QUALITY_PLAN.md). Сначала проверь ограничения текущей очереди. При паузе APK не запускай полные проверки, сборки и Gradle, не изменяй приложение и версии.

В Q1 сверяй [карту](../../../docs/PRODUCT_INVENTORY.md) с индексами трёх репозиториев через `node scripts/quality-inventory.mjs` из anime-app. Отдельно сверь изменения рабочего дерева, пути получателей и поведение при отказе. Проверь вручную вход и удаление с учётом копий. Запиши границы покрытия. Для дальнейших этапов связывай выводы с ID потока и проверяемым условием.

Для продолжения работ после аудита используй [очередь стабилизации](../../../docs/STABILIZATION.md) и навык `anipulse-stabilization`. Для SEO проверяй доступность исторических лидеров отдельно от текущей карты. Для потерь трафика разделяй даты наблюдения, первого отказа и последнего обхода. Для аналитики указывай период, знаменатель и единицу учёта.

## 1. Non-Negotiable Audit & Refactoring Guardrails

1. **Evidence-Only Findings**:
   - Every reported bug, security risk, or performance bottleneck must cite exact file paths, line numbers, runtime measurements, or failing test/command outputs — never speculate.
   - Classify every finding as **P0 (Critical)**, **P1 (High)**, **P2 (Medium)**, or **P3 (Low / Hygiene)**.
2. **Confidentiality & Secret Hygiene**:
   - Never commit unpatched vulnerability reports or exploit paths to Git; store detailed security findings only in gitignored `SECURITY_AUDIT_YYYY-MM-DD.md` or Antigravity artifacts.
   - Never read, print, log, or commit `.secrets/`, `*.dpapi`, `.env`, `smtp.json`, tokens, user email lists, or raw VPS IPs.
3. **Protected Android Files (Read-Only During Audit)**:
   - Never edit `SettingsStore.kt`, `AppDatabase.kt`, `DatabaseKey.kt`, `AppIntegrity.kt`, `AnimeLibApp.kt`, `MainActivity.kt`, `network_security_config.xml`, `AndroidManifest.xml`, `proguard-rules.pro`, or `app/build.gradle.kts` without explicit owner confirmation.
4. **Monolith Decomposition Protocol (`gateway.js`, `PlayerScreen.kt`, `ProfileScreen.kt`, `Player.tsx`, CSS)**:
   - **API Gateway (`anime-app/server/gateway.js`)**: Whenever extracting ANY new `server/<module>.js` file, you MUST update all 4 in the same commit:
     1. `server/deploy/anipulse-gateway.security.conf` (`ReadOnlyPaths`);
     2. `server/deploy/check-deploy-drift.sh` (`compare_host`);
     3. `server/deploy/DEPLOY.md` (module list & `MODULES="..."`);
     4. `docs/PRODUCT_INVENTORY.md` (inventory anchor `app:server/<module>.js`).
     Verify immediately with `scripts/audit-baseline.ps1` + `scripts/security-check.ps1 -Strict` + `node scripts/quality-inventory.mjs` + `node --test "server/tests/*.test.js"`.
   - **Android & Web Monoliths (`> 600` lines)**: Extract one cohesive concern per commit (e.g., player controls overlay, download quality picker, profile security dialog, CSS module) and preserve exact behavior before optimizing.
   - **Never break legacy clients**: Keep `/alapi/*` response keys backward-compatible with active published/queued APKs (`1.2.1` RuStore, `1.2.7` Yandex TV, `1.2.8` moderation, `1.2.13` Direct) and preserve `/plus` route + legacy JSON aliases.
5. **DE VPS `xray` Safety (legacy alias NL)**
   - Never stop, restart, or alter `xray` (`:443`) or change DE Caddy off `https_port 8443`.

## 2. 12-Block Routing & Companion Skills

| Block | Scope | Required Companion Skills / Tools |
|---|---|---|
| **1. API Gateway & Server Security** | `anime-app/server/*.js`, JSON stores, locks, rate-limits, SSRF/CSRF/IDOR, `gateway.js` split | `anipulse-security`, `node --test "server/tests/*.test.js"` |
| **2. Video Engine, Player & Offline** | `PlayerScreen.kt`, `Player.tsx`, `Anime4K*`, `PlayerBufferPolicy.kt`, `data/video/*`, `data/download/*`, `kodik-*`, `anilibria-match.js`, `WatchParty*` | `anipulse-parity`, `anipulse-qa-devices`, `qa-canary.mjs` |
| **3. Account, Keeper, Donations & Social** | `ProfileScreen.kt`, `ProfileViewModel.kt`, `ProfileClient.tsx`, `DonateSupport.kt`, `PlusHubScreen.kt`, `SupportClient.tsx`, `donate.js`, `wave3.js`, `Comments.tsx` | `anipulse-parity`, `anipulse-security`, `check-keeper-brand.ps1` |
| **4. Content Screens & Degraded UX** | `Home`, `Catalog`, `Schedule`, `My/Library`, `Title`, `SearchAutocomplete`, widget, WorkManager, upstream failure / guest-merge / `401` / network-switch UX | `anipulse-parity`, `anipulse-qa-devices` |
| **5. Design System, Layout, A11y & TV D-pad** | Web CSS (`approved-design.css` + `cinema.css` + `base.css` + Tailwind 4), `Theme.kt`, `TvSupport.kt`, 5 viewports × 3 themes, `fontScale`, PiP, iOS `safe-area` | `anipulse-parity`, `a11y-debugging`, Playwright `01-layout-matrix` |
| **6. Performance, CWV, Cache & Memory** | LCP/INP/CLS, bundle chunks, `sw.js`, `Onest` fonts, poster `504` resilience, Android startup / Coil / `armeabi-v7a` RAM | `debug-optimize-lcp`, `web-perf`, `anipulse-qa-devices` |
| **7. SEO, GEO, Schema & Legal** | `robots.ts`, sharded `sitemap`, `llms*.txt`, JSON-LD, SSR coverage, 6 legal pages + `store-assets/yandex-tv/{eula,privacy}.html` | `seo-technical`, `seo-geo`, `seo-schema`, `check-site.mjs` |
| **8. Android Client Security & Store Compliance** | Protected files (read-only), `GatewayApi.kt`, `GatewayFailoverInterceptor.kt`, `CrashReporter.kt`, RuStore п. 6.4, Yandex TV limits | `anipulse-security`, `anipulse-release-deploy`, `rustore_publish.py --validate-only` |
| **9. Growth Bots & Video Pipelines** | `AnimuPuls_TG` (`bot/`, `vk_bot/`, `parsers/`, `shorts/`), `plus_bridge.py`, VK clip reach (`video.save` vs `shortVideo.create`) | `anipulse-tg-ops`, `anipulse-security`, `AnimuPuls_TG/scripts/preflight.ps1 -StrictUx -StrictVk` |
| **10. Infra, Docker, Dependencies & Repo Hygiene** | `server/deploy/*`, `AnimuPuls_TG/deploy/*`, `anipulse-web.Dockerfile`, lockfiles, CI SHA pins, stale worktrees / `_probe_*` / old docs | `anipulse-security`, `anipulse-release-deploy`, `check-deploy-drift.sh`, `audit-baseline.ps1` |
| **11. Mail (SMTP/DNS), Analytics & DR Backups** | SMTP bounces, `SPF/DKIM/DMARC`, Metrika + `ym-hide-content`, `analytics-store.js`, `bug-report-store.js`, isolated `/tmp` decrypt drill of `AES-256-GCM` backup | `anipulse-security`, `audit-baseline.ps1 -Remote` |
| **12. API Contracts, Scale Limits & Media Assets** | `/alapi/*` DTO parity across 4 clients + QA sandbox, JSON growth vs `MemoryMax=512M` + SQLite trigger plan, `assetlinks.json`, PWA, stale `public/` media | `anipulse-parity`, `audit-baseline.ps1 -Remote` |

## 3. Mandatory Baseline & Post-Block Verification Commands

```powershell
# Fast baseline + security + keeper brand + monolith/hygiene/contract telemetry
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunAuditBaseline

# Full remote read-only telemetry snapshot (DNS SPF/DMARC, VPS JSON sizes, 0600 perms)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -Strict -RemoteStat
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\audit-baseline.ps1 -Remote -JsonOut e:\project\project\anime-app\qa-report\audit-baseline.json

# Offline Q1/Q2 local gate while APK pause is active (no Gradle/APK/SSH)
node e:\project\project\anime-app\scripts\q1-verify.mjs --all-server

# Full sequential local regression gate (Gateway -> TG/VK -> Web -> Android Direct + RuStore; strictly after APK pause lifts)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunTests
```
