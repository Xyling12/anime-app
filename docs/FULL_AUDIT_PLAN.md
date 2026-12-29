# Мастер-план полного аудита и рефакторинга экосистемы AniPulse

> Перед работой открой [актуальную очередь и ограничения](STABILIZATION.md), [план Q1–Q8](QUALITY_PLAN.md) и [карту продукта](PRODUCT_INVENTORY.md). Прежние результаты относятся к указанным в них ревизиям. Метка NL в исторических примерах относится к перенесённому в Германию узлу. Во время паузы APK пропусти команды, затрагивающие Android, и полные прогоны с Gradle.

Для новых работ по результатам аудита 28 декабря используй [очередь стабилизации](STABILIZATION.md). Закрытие исторического блока не подтверждает отсутствие повторных ошибок.

Документ фиксирует структурированное разбиение всей экосистемы **AniPulse** (`anipulse-web`, `anime-app`, `AnimuPuls_TG`, оба боевых VPS, DNS/SMTP, Docker, CI/CD и площадки публикации) на **12 независимых блоков** для системного разбора на баги, рефакторинг, безопасность, UI/UX, производительность, SEO/GEO, паритет, инфраструктуру и техдолг.

Дата фиксации точки старта: **25 декабря 2026**.

---

## 1. Правила и предохранители аудита (соблюдать в каждом блоке)

1. **Конфиденциальность находок безопасности:**
   - Подробные описания незакрытых уязвимостей и сценарии эксплуатации НЕ коммитить в отслеживаемые файлы Git.
   - Фиксировать их только в gitignored-файле `SECURITY_AUDIT_YYYY-MM-DD.md` или в локальных артефактах сессии; в коммиты и документацию попадают только факты после закрытия и подтверждения тестами.
2. **Нулевая утечка секретов, PII и IP:**
   - Никогда не читать, не выводить и не логировать содержимое `.secrets/`, `*.dpapi`, `.env`, `smtp.json`, токены ботов/OAuth, ключи подписи APK, списки email пользователей и сырые IP-адреса серверов.
3. **Защищённые файлы Android (только Read-Only аудит):**
   - `SettingsStore.kt`, `AppDatabase.kt`, `DatabaseKey.kt`, `AppIntegrity.kt`, `AnimeLibApp.kt`, `MainActivity.kt`, `network_security_config.xml`, `AndroidManifest.xml`, `proguard-rules.pro`, `app/build.gradle.kts`.
   - Любое изменение в них допускается **только после отдельного подтверждения владельца**.
4. **Неприкосновенность узла NL (`xray :443`):**
   - Порт `:443` на Нидерландском VPS принадлежит `xray`. Никогда не останавливать/не менять `xray` и не переносить NL Caddy с `https_port 8443`.
5. **Протокол безопасного рефакторинга монолитов:**
   - При распиле `server/gateway.js` (`5 868` строк) каждый новый `server/*.js` модуль обязан быть одновременно добавлен:
     1) в `server/deploy/anipulse-gateway.security.conf` (`ReadOnlyPaths`);
     2) в `server/deploy/check-deploy-drift.sh` (`compare_host`);
     3) в `server/deploy/DEPLOY.md` и проверен через `scripts/audit-baseline.ps1` + `scripts/security-check.ps1 -Strict` + `node --test "server/tests/*.test.js"`.
   - При распиле `PlayerScreen.kt` (`3 046`), `ProfileScreen.kt` (`2 885`), `Player.tsx` (`2 184`), `TitleScreen.kt` (`1 553`), `ProfileViewModel.kt` (`1 524`), `ProfileClient.tsx` (`1 272`), `GatewayApi.kt` (`1 214`), `trailer.py` (`1 099`) делать по одному логическому шагу за коммит с полным прогоном локального гейта.
6. **Локальная проверка до пуша и деплоя (Local-First) + последовательные сборки на Windows:**
   - Никогда не запускать `next build` и `.\gradlew.bat` параллельно; после Gradle всегда выполнять `.\gradlew.bat --stop`.
   - Для `anipulse-web` используется строго `pnpm` (`pnpm-lock.yaml`).

---

## 2. Шкала приоритетов находок

| Уровень | Критерий | Реакция |
|---|---|---|
| **P0 (Critical)** | Уязвимость безопасности, краш/OOM у пользователей, потеря данных, поломка плеера/оплаты/входа, сбой доставки писем или бэкапов, риск отклонения в RuStore/Яндекс ТВ | Исправлять немедленно до следующих фич |
| **P1 (High)** | Заметный UX/вёрсточный дефект, деградация CWV/SEO/GEO, расхождение паритета Web ↔ Android/TV, рассинхрон API-контрактов | Закрывать в рамках текущей волны |
| **P2 (Medium)** | Крупный рефакторинг монолитов, оптимизация CSS/бандлов, стабилизация ботов/клипов, усиление тестов | Выполнять планово малыми безопасными PR/коммитами |
| **P3 (Low / Hygiene)** | Уборка мёртвых файлов, старых ассетов, одноразовых скриптов, актуализация доков | Чистить пакетно с проверкой `preflight.ps1` |

---

## 3. Двенадцать блоков аудита

| № | Блок | Охват | Профильные скиллы / инструменты | Приоритет | Статус |
|---|---|---|---|---|---|
| **1** | **API-шлюз, хранение данных и серверная безопасность** | `anime-app/server/*.js` (`gateway.js` `6 900 → 5 868`, +5 модулей, `20/20` в `ReadOnlyPaths` + `check-deploy-drift.sh`) | `anipulse-security`, `node:test` (`139/139`), `security-check.ps1` | P0 | `[x]` |
| **2** | **Видеодвижок, плеер, источники и офлайн-загрузки** | `PlayerScreen.kt` (`3 116 → 1 896`), `Player.tsx` (`2 263 → 1 310`), `Anime4K*`, `DownloadManager`, `EpisodeDownloadWorker`, `WatchParty*`, `hls-relay.js` | `anipulse-parity`, `anipulse-qa-devices`, Playwright (`65/65`), BlueStacks (`14/14`) | P0 | `[x]` |
| **3** | **Аккаунт, «Хранитель», донаты, профиль и соцфункции** | `ProfileScreen.kt` (`2 941 → 1 191`), `ProfileClient.tsx` (`1 324 → 333`), `Wave3ProfilePanels.tsx` (`1 084 → 4`), `DonateSupport` (разбит на 5 файлов), `donate.js`, `SyncRepository.kt` | `anipulse-parity`, `anipulse-security`, `check-keeper-brand.ps1` (`0`), Playwright (`65/65`) | P0 | `[x]` |
| **4** | **Контентные экраны и крайние UX-сценарии** | `TitleScreen` (разбит на 5 файлов), `HomeScreen` (5 файлов), `LibraryScreen` (4 файла), 401 без потери локальных данных, TV 2-колоночный вход (`HARPER`/`MiTV`), донхуа/пустые озвучки + Retry, `NotifyWorker` deep-link + 30 подписок, `NetworkMonitor`, паритет оценки `8.72` | `anipulse-parity`, `anipulse-qa-devices`, Playwright (`65/65`), BlueStacks (`14/14`) | P1 | `[x]` |
| **5** | **Дизайн-система, вёрстка, адаптивность, A11y и TV D-pad** | Root-cause 14 крашей `Placement happened before lookahead` (`composeBom 2025.06.01`, дедуп ключей `PlayerMenus`), WCAG AA светлой темы + 5 палитр (`#B45309`/`#D61F69`), `AnnouncementBanner` light, `tvOverscanSafe`, A11y (`useDialogA11y`, `combobox`/`listbox`, `:focus-visible`, `SelectMenu`), iOS `safe-area`, чистка 14 мёртвых CSS-классов | `anipulse-parity`, `a11y-debugging`, Playwright (`65/65`), BlueStacks (`14/14`) | P1 | `[x]` |
| **6** | **Производительность, Core Web Vitals, кэш, PWA и память** | `Anime4KSurfaceView` EGL pre-flight + circuit-breaker (`35` крашей Яндекс ТВ), 32-bit OOM (`PlayerBufferPolicy`, `DownloadManager` stream, `PosterRequests` RGB_565, `dagger.Lazy` Room), Web `/catalog` SSR без `Suspense` (CLS), `/schedule` кэш TZ + `-28%` HTML, `sw.js` v10 (Nav Preload + SWR), image SWR + `upstream-http` (`504` постер) | `debug-optimize-lcp`, `web-perf`, `anipulse-qa-devices`, Playwright (`65/65`), BlueStacks (`14/14`) | P1 | `[x]` |
| **7** | **SEO, GEO (AI-поиск), Schema.org и юрконтур** | Починка 5 сломанных FAQ #1 на посадочных, `nl-edge.Caddyfile` `/robots.txt` `Disallow: /`, `/og/poster/[id]` LRU + PNG fallback, `rel="nofollow"` на `/watch/`, 6 расхождений фактов `llms*.txt`, полная синхронизация 152-ФЗ (Web + `legal-pages.js` + `yandex-tv/{eula,privacy}.html`, `25 декабря 2026`) | `seo-technical`, `seo-geo`, `seo-schema`, `check-site.mjs` | P1 | `[x]` |
| **8** | **Клиентская безопасность Android/TV и комплаенс сторов** | Защищённые файлы (read-only аудит, 0 правок), `GatewayApi.kt` (`1 407 → 15`, 9 доменных файлов), `DialogSecurity.kt`, `CrashReporter`, `ClientTelemetry`, `rustoreRelease` п. 6.4 и гейтинг биллинга, `yandex-tv/*.html`, CI Trivy `rustore` | `anipulse-security`, `anipulse-release-deploy`, Gradle `direct+rustore`, `rustore_publish.py` | P0 | `[x]` |
| **9** | **Экосистема роста: Telegram-бот, VK-бот, парсеры и Shorts/Clips** | `AnimuPuls_TG`: разбиение монолитов `shorts/moment.py` и `shorts/trailer.py` на 9 модулей с фасадами (0 циклов, защита monkeypatch/Gemini header), `validate_vk_group_id()`, Seinen `25 → 42`, `VK_USE_SHORT_VIDEO_API=1`, SQLite WAL/`busy_timeout`/`query_only`, `_safe_gateway_url` + `follow_redirects=False`, `_resolve_tz()`, `RotatingFileHandler`, уборка 11 мёртвых файлов, пины `requirements*.txt` | `anipulse-tg-ops`, `anipulse-security`, `preflight.ps1 -StrictUx -StrictVk` (`505` pytest / `53` TG / `37` VK) | P2 | `[x]` |
| **10** | **Инфраструктура (RU + NL), Docker, зависимости, CI/CD и гигиена** | `server/deploy/*` (NL Caddy headers + `3MB` + `-Strict-Transport-Security`, systemd hardening gateway/backup/sync и 6 юнитов `AnimuPuls_TG`, перенос вторника `anipulse-vk-post.timer` на `12:30 UTC`), `Retry-After` на Shikimori `429`, `catalog.ts` wall-clock timeout/jitter/дедуп, `SITEMAP_CACHE_PATH v3`, фикс гонки Watch Party (`65/65` E2E), `/android-tv` title `62` симв., `.github/workflows/*` (`bash -n`/CRLF, job-level perms, Node 22, LF), `git rm DTF-AND-4PDA-DRAFTS.md` | `anipulse-security`, `anipulse-release-deploy`, `check-deploy-drift.sh` (`34/35`), `audit-baseline.ps1 -Remote` (`0/1`) | P1 | `[x]` |
| **11** | **Почта (SMTP/DNS), аналитика, мониторинг и DR-восстановление** | `validateUserEmail` + MX + SMTP pooling/config, `analytics-store.js` (>31d скаляры + >35d отказы), `Metrika` (`webvisor: false` + `ym-hide-content`), `backup.js` allowlist + `--verify`/`--restore` + legacy совместимость, SHA-256 sync/recv, живой DR-тест расшифровки `AES-256-GCM` | `anipulse-security`, `backup.test.js`, `audit-baseline.ps1 -Remote` | P0 | `[x]` |
| **12** | **Контракты API, масштабируемость данных, PWA/App Links и медиа-ассеты** | Починка `tgDubFilter` (`plus_bridge.py`), `announcements.ts`/`legal.ts` same-origin, DTO-паритет, `qa-sandbox` `/alapi/avatar-img`, Phase 0 `sync.json`/`u.stats` + расчёт OOM-потолка (`~2 500–3 000` юз.) и план `node:sqlite`, `assetlinks.json` сверка, `manifest.json`, `-11.5 МБ` PNG/мусора (`tv/*.webp` + `src/assets/fonts`) | `anipulse-parity`, `audit-baseline.ps1`, `node:test` (`149/149`), `pytest` (`480`) | P1 | `[x]` |

---

## 4. Порядок прохождения волнами

1. **Волна A — Ядро, безопасность, деньги и почта (P0):** Блоки `1 → 2 → 3 → 8 → 11` — **[x] ЗАВЕРШЕНО (25.12.2026)**: двойной проход (5 субагентов аудита + 3 субагента реализации + 3 независимых ре-аудитора + доводка всех P1/P2), проверено `139/139` шлюз, `65/65` Playwright, `464` pytest + `53` TG + `37` VK, Gradle `direct`+`rustore` (`0` предупреждений), BlueStacks `14/14` (`0` крашей/ANR). Правки в защищённых файлах Android и ручные операции на VPS вынесены на отдельное подтверждение владельца.
2. **Волна B — Витрина, скорость, SEO/GEO и контракты (P1):** Блоки `4 → 5 → 6 → 7 → 12` — **[x] ЗАВЕРШЕНО (25.12.2026)**: двойной проход (5 субагентов аудита + 4 субагента реализации + 3 независимых враждебных ре-аудитора + 3 фиксера всех P0/P1/P2/P3 замечаний), проверено `149/149` шлюз (`node:test`), `480` pytest + `53` TG + `37` VK, `pnpm run check` (`0/0`) + `next build` (`30/30`) + Playwright (`65/65`), Gradle `direct`+`rustore` + `lintDirectDebug` + `R8` (`0` ошибок), BlueStacks `14/14` (`0` крашей/ANR), `security-check.ps1 -Strict` (`0/0`), `0/10` защищённых файлов Android не изменялись.
3. **Волна C — Инфра, боты и генеральная уборка (P1–P2):** Блоки `10 → 9` — **[x] ЗАВЕРШЕНО (25.12.2026)**: разбиение `shorts/moment.py` и `shorts/trailer.py` с фасадами, уборка 11 мёртвых скриптов `AnimuPuls_TG` и `DTF-AND-4PDA-DRAFTS.md`, `Retry-After` (`gateway.js`) + `AbortSignal`/jitter/дедуп (`catalog.ts`), фикс гонки Watch Party (`usePlayerWatchParty.ts`), `/android-tv` title `62` симв., `SITEMAP_CACHE_PATH v3`, харденинг systemd (Moscow + NL) и `-Strict-Transport-Security` на NL `:8443`, выкатка всех 3 репо, 3 независимых Cross-Wave аудитора (0 P0/P1 по всем 12 блокам). Проверено: `AnimuPuls_TG` `505` pytest / `53` TG / `37` VK, `anime-app` `151/151` `node:test`, `anipulse-web` `65/65` Playwright, `check:site` (`0` ошибок), `qa-canary` (`24/24`), `security-check -Strict -RemoteStat` (`0/0`), `audit-baseline -Remote` (`0/1`), `check-deploy-drift` (`34/35`).

---

## 5. Стартовая команда замера базы (Baseline Gate)

Перед началом работы над любым блоком и после закрытия каждой волны прогонять:

```powershell
# 1. Быстрый предполёт + безопасность + чистота бренда Хранителя + телеметрия техдолга/контрактов
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunAuditBaseline

# 2. То же + удалённый read-only срез VPS (права 0600, размеры JSON, DNS SPF/DMARC, дрейф)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -Strict -RemoteStat
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\audit-baseline.ps1 -Remote -JsonOut e:\project\project\anime-app\qa-report\audit-baseline.json

# 3. Полный последовательный прогон всех локальных автотестов (Gateway -> TG/VK -> Web -> Android)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunTests
```
