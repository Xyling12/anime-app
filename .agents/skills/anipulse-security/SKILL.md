---
name: anipulse-security
description: >-
  Use for data lifecycle inventory (Q1), defensive controls (Q2), and reviewing security-sensitive
  code, authentication/OAuth/session flows, cookies/CSRF/CSP headers, SSRF/proxy/HLS
  relays, YooMoney webhooks, systemd units, Caddyfiles, backups, CI workflows, dependencies,
  or protected Android encryption/integrity files across Web (anipulse-web), Android /
  Android TV & API Gateway (anime-app), and AnimuPuls_TG.
---

# AniPulse Ecosystem Security & Hardening Runbook

Unified defensive security rules, architectural invariants, and verification gates across all 3 repositories (`e:\project\project\anipulse-web`, `e:\project\project\anime-app`, `e:\project\project\AnimuPuls_TG`) and both production VPS nodes (Moscow `anipulsetv.ru` and Germany `anipulsetv.duckdns.org:8443`).

Перед выбором команд проверь [ограничения](../../../docs/STABILIZATION.md). При паузе APK оставь Android в режиме чтения исходников и исключи общий прогон с Gradle. Для [Q1–Q2](../../../docs/QUALITY_PLAN.md) дополни [карту](../../../docs/PRODUCT_INVENTORY.md) по цепочке «цель → получатель → хранение → очистка → резерв». Различай срок, ротацию, окно отчёта и фактическую дату удаления.

Сверяй штатные сценарии на синтетических данных. Укажи ожидаемое поведение после выхода, смены пользователя, удаления и восстановления, источник доказательства и остаток проверки. Политику внешней службы и состояние работающего узла по локальному коду не подтверждай.

## 1. Operational Security (OpSec) & Secret Hygiene

1. **Zero Secret / IP Exposure**:
   - Never read, print, paste into chat, log, or commit any password, keystore credential, private key, OAuth secret, bot token, VK/YouTube/TikTok token, Gemini API key, YooMoney secret, `X-Anipulse-Edge-Secret`, `.dpapi` file, `.env` value, or raw infrastructure IPv4/IPv6 address.
   - Local Windows secrets live outside git in `C:\Users\user\.secrets\` (`keystore.properties`, `*.dpapi`); Linux secrets live in `/opt/anipulse/` (Moscow, `0600`) and `/etc/anipulse/` + `/etc/caddy/anipulse-edge-secret.caddy` (DE, legacy alias NL, `0600`).
2. **Audit Report Confidentiality**:
   - Never commit detailed unpatched vulnerability reports or exploit scenarios into tracked git files.
   - Store local working audit blueprints in `SECURITY_AUDIT_YYYY-MM-DD.md` (gitignored in all 3 repos and blocked by `.githooks/pre-commit`) or in Antigravity conversation artifacts.
3. **Android Security-Protected Files (STOP & ASK OWNER FIRST)**:
   - Never modify the protected files listed in [AGENTS.md](../../../AGENTS.md) without explicit owner approval.
     - `app/src/main/java/com/anipulse/app/data/SettingsStore.kt`
     - `app/src/main/java/com/anipulse/app/data/db/AppDatabase.kt`
     - `app/src/main/java/com/anipulse/app/data/db/DatabaseKey.kt`
     - `app/src/main/java/com/anipulse/app/data/AppIntegrity.kt`
     - `app/src/main/java/com/anipulse/app/AnimeLibApp.kt`
     - `app/src/main/java/com/anipulse/app/MainActivity.kt`
     - `app/src/main/res/xml/network_security_config.xml`
     - `app/src/main/AndroidManifest.xml`
     - `app/proguard-rules.pro` and `app/build.gradle.kts`

## 2. Core Security Invariants by Layer

### A. Authentication, Sessions, OAuth & Client Storage (`gateway.js`, `anipulse-web`, `anime-app`)
1. **Password Hashing & Concurrency**:
   - Hash passwords exclusively with `scrypt2` (`N=32768, r=8, p=1`, 16-byte random salt, `crypto.timingSafeEqual`, `DUMMY_SCRYPT_HASH` on unknown logins).
   - Cap concurrent `scrypt` operations with an in-process semaphore so Node's 4-thread `libuv` pool is never starved for `dns.lookup` (`createSafeLookup`).
   - **Zero-`await` Mutation Rule for `users.json`**: Never hold a `loadUsers()` snapshot across an `await` (`hashPassword`, `checkPassword`, `fetchFollow`, `sendMail`) and then call `saveUsers(db)`. Serialize `users.json` mutations through an in-process lock or re-load and re-validate synchronously right before `saveUsers(db)`.
2. **Cookies, CSRF & OAuth Binding**:
   - Web sessions use `__Host-anipulse_session` (`HttpOnly; Secure; SameSite=Lax; Path=/`) + `X-AniPulse-Client: web` and strict `Origin` allowlist checks on all state-changing cookie-authenticated endpoints.
   - Every OAuth flow (Web and Android, login and `link.<code>`) must bind initiation to completion via `__Host-oauth_bind` (verified through `/callback` and `POST /alapi/auth/exchange`) plus client-side state/confirmation (`pendingOAuthAtMs` + `FLAG_SECURE` dialog on Android; `sessionStorage` nonce on Web).
   - Bind local browser/app watch-history & favorites storage (`localStorage` / `PlayerUiPrefs`) to `ownerUserId` so switching accounts or logging out never merges User A's local history into User B's `/alapi/sync`.
3. **Nicknames, Input & Prototype Safety**:
   - Enforce strict character allowlists on `nick`, block control/bidi/zero-width characters, reserve system/brand identifiers (`anipulse`, `admin`, `moderator`, `system`, `support`, `__proto__`, `constructor`, `prototype`), and never delete `type === 'system'` notifications during user account deletion.
   - Use `Object.create(null)` (or `Map`) for any dictionary keyed by user-supplied strings (`version`, `source`, `nick`, `animeId`).

### B. Edge Trust, SSRF, HLS Relay & Media Pipelines (`proxy-security.js`, `hls-sign.js`, `hls-relay.js`, `AnimuPuls_TG`)
1. **Shared Edge Secret Isolation (`X-Anipulse-Edge-Secret`)**:
   - On DE Caddy (`nl-edge.Caddyfile`, legacy filename preserved), attach `anipulse-edge-secret.caddy` **only** on `/alapi/*` (never on catch-all routes).
   - On Moscow Caddy (`Caddyfile`), strip `-X-Anipulse-Edge-Secret` and `-X-Anipulse-Client-IP` before proxying to any non-gateway upstream (`127.0.0.1:8091` Next.js web, `127.0.0.1:8080`, etc.).
   - Restrict `/internal/tg-notify` on DE VPS (legacy alias NL) to Moscow VPS origin IP + timing-safe secret check + rate limit.
2. **SSRF & Upstream Fetchers**:
   - All Node.js outbound fetches must validate `assertSafeHttpsUrl` + `createSafeLookup` (including pre-validating target DNS before `CONNECT` via `KODIK_PROXY`) and enforce strict `maxBytes`, redirect hop caps, and host allowlists.
   - All Python (`AnimuPuls_TG`) outbound media/feed fetches (including Telegram media, RSS feeds, and VK Pillow card/DM poster downloads in `shorts/vk_cards.py` / `vk_bot/`) must route through `bot/net_security.py` (never weaken private/reserved IP checks), parse XML with `defusedxml.ElementTree` (never `xml.etree.ElementTree`), pass `io.BytesIO(...)` (never raw `str`) into `feedparser.parse()`, and pass `-tls_verify 1` + `-protocol_whitelist https,tls,tcp,crypto` to `ffmpeg` on remote HLS URLs.
3. **XSS, CSP & Media Proxy Isolation**:
   - Every JSON-LD `<script type="application/ld+json">` in `anipulse-web` must serialize through `safeJsonLd()`.
   - Every binary/image/HLS proxy endpoint (`/alapi/shikimori/*`, `/alapi/avatar-img`, `/og/poster/[id]`, `/hls/*`) must validate raster/media MIME allowlists (never pass through `text/html` or `image/svg+xml`) and emit `X-Content-Type-Options: nosniff` + `Content-Security-Policy: default-src 'none'; sandbox`.

### C. Systemd Sandboxing, File Permissions & DE `xray` Safety
1. **DE VPS (legacy alias NL)**. `xray` owns `:443` on DE VPS. **NEVER** stop, restart, or modify `xray`, and never move DE Caddy off `https_port 8443`.
2. **Code Immutability vs Writable Data**:
   - Production `.js` modules, `node_modules`, `app-version.json`, and `*.apk` must not be writable by runtime service processes: keep them covered by `ReadOnlyPaths=` (and/or `root:root` `0644` ownership).
   - Data JSON files (`users.json`, `sync.json`, `donations.json`, `notifications.json`, etc.) and secret files must maintain `0600` permissions (`UMask=0077` + explicit `{ mode: 0o600 }`).
   - On DE VPS (legacy alias NL), every `AnimuPuls_TG` unit that rotates OAuth tokens (`anipulse-shorts`, `anipulse-moment`, `anipulse-comments`, `anipulse-vk-post`) under `ProtectSystem=strict` must include `/etc/anipulse/secrets` in `ReadWritePaths=` and use atomic `0600` temp-file rename (`os.replace`) with file locking. Read-only bot daemons (`anipulse-vk-bot.service` reading `vk-community-token.json` `0600`) must keep `ProtectSystem=strict`, `UMask=0077`, `CapabilityBoundingSet=`, `MemoryMax=256M`, and never log tokens or upload URLs.
3. **Encrypted Off-Site Backups, Deletion STOP-Gate & Internal Endpoints (Q2)**:
   - `backup.js` excludes all secret/ephemeral files (`EXCLUDED_FILES`, incl. `.gateway-flush.token`, `account-deletions.jsonl`, `registration-paused.flag`), encrypts snapshots with AES-256-GCM (`ANIPULSE_BACKUP_KEY_FILE`), replicates encrypted `backup`/`deletions`/`avatars` streams to DE VPS, and enforces fail-closed `--restore` (requires `--deletion-journal` + `--expected-deletion-tip` or `--confirm-deletions-complete-as-of`, sets monotonic `users.seq` + default `registration-paused.flag` lifted only via `--confirm-seq`, and rotates epoch `u.tv` via `--invalidate-sessions`; rotate `auth-secret` on DR without `revoked-tokens.json`).
   - `POST /alapi/internal/flush` is loopback-only (`127.0.0.1`), blocked with `403` in Moscow `Caddyfile`, rejects any proxy header (`X-Forwarded-*`, `X-Real-IP`, `Forwarded`, `Via`, `X-Anipulse-Edge-Secret`, `X-Anipulse-Client-IP`), and validates `.gateway-flush.token` via `timingSafeEqual`.
   - `/alapi/internal/tg/*` (`sync-state`, `ack-revocations`, `mark-reminded`) requires `tg-bridge-secret` and rejects `X-Anipulse-Client-IP`.
   - DE off-site bot backups split privilege across `anipulse-bot-backup.service` (`PrivateNetwork=true`, `/etc/anipulse/bot-backup.key`, TTL pruning OFF by default) and `anipulse-bot-backup-sync.service` (`InaccessiblePaths` for key and open SQLite DBs) → Moscow `anipulse-bot-backup-recv.sh` (no key on Moscow).
   - Web Yandex Metrika (`111767676`) is strictly opt-in (`anipulse_analytics_consent_v1 === "granted"`), with zero `<noscript>` pixel or pre-consent `mc.yandex.ru` requests. See [INCIDENT_RESPONSE_RUNBOOK.md](../../../docs/INCIDENT_RESPONSE_RUNBOOK.md).

## 3. Mandatory Security Pipeline Commands

Run these checks before starting or concluding any security or release wave:

```powershell
# 1. Local cross-repo security invariant & supply-chain check (< 5 sec)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1

# 2. Local offline Q1/Q2 full gate without Gradle/APK/SSH
Set-Location e:\project\project\anime-app
node scripts/q1-verify.mjs --all-server

# 3. Local + read-only production VPS permission & drift verification (no secrets read)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -RemoteStat
Set-Location e:\project\project\anime-app
& "C:\Program Files\Git\bin\bash.exe" -c "HOST=anipulsetv.ru NL_HOST=anipulsetv.duckdns.org ./server/deploy/check-deploy-drift.sh"

# 4. Full sequential preflight + security + test suite (strictly after APK pause lifts)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunTests
```
