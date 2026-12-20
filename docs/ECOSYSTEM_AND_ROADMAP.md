# Паспорт экосистемы и план работ AniPulse

Сводный документ, связывающий три репозитория и два боевых узла платформы **AniPulse** в единый инженерный конвейер и фиксирующий актуальное состояние проекта — релиз **`1.2.6` (`versionCode = 42`, 20 декабря 2026)** — и приоритетный план следующих шагов.

---

## 1. Состав экосистемы, инфраструктура и конвейеры проверки

### Репозитории

| Репозиторий | Назначение | Основная ветка | Автотесты и локальный гейт | CI / Security в GitHub Actions | Профильные скиллы |
|---|---|---|---|---|---|
| [`anime-app`](../README.md) | Android / Планшеты / Android TV / Яндекс ТВ (`app/`) + API-шлюз `/alapi/*` и HLS-ретранслятор (`server/`) | `main` | `node --test "server/tests/*.test.js"` (103 теста), `./gradlew testDirectDebugUnitTest` | `ci.yml`, `security.yml` (Gitleaks, Semgrep Kotlin/Android/JS, NPM Audit, Trivy Gradle lock) | `anipulse-qa-devices`, `anipulse-release-deploy`, `anipulse-security` |
| `../anipulse-web` | Боевой сайт `https://anipulsetv.ru` и зеркало `:8443` (Next.js 16.4, React 19, Tailwind CSS 4, `hls.js`) | `master` | `npm run check` (`eslint --max-warnings=0 && tsc --noEmit`), `npm run build`, `npm run check:site` | `ci.yml`, `docker-publish.yml` (BuildKit GHA cache), `deploy.yml` (`check-site` + `IndexNow`), `security.yml` | `anipulse-parity` |
| `../AnimuPuls_TG` | Telegram Forum-бот (5 топиков), VK-автопостинг и конвейер YouTube Shorts / VK Клипов / TikTok | `main` | `.\.venv\Scripts\python.exe -m pytest tests -m "not network" -q` (429 тестов) | `ci.yml` (Python 3.12/3.13 + LF/bash check), `security.yml` (Gitleaks, Semgrep Python, Trivy) | `anipulse-tg-ops` |

### Боевые узлы (двухсерверная схема)

| Узел | Публичный вход | Сервисы и порты | Назначение и ограничения |
|---|---|---|---|
| **Основной VPS (Москва)** | `https://anipulsetv.ru` (`:80`, `:443`) | Docker `anipulse-web-web-1` (`127.0.0.1:8091`), `anipulse-gateway.service` (`127.0.0.1:8090`, `MemoryMax=512M`), `anipulse-backup.timer` (`03:40 UTC`), `anipulse-backup-sync.timer` (`03:55 UTC`), `caddy` | Основной SSR-фронтенд, API-шлюз `/alapi/*` (с автопереключением Shikimori/метаданных на NL-прокси при обрывах TLS ТСПУ), JSON-базы (`0600`), приём баг-репортов (`bug-report-store.js`), ежедневные `AES-256-GCM` бэкапы (`/etc/anipulse/backup.key` `0440`, 14 снимков `*.json.gz.enc` `0600`) с off-site репликацией на NL. |
| **Edge-зеркало и бот-VPS (Нидерланды)** | `https://anipulsetv.duckdns.org:8443` (`:80` -> `:8443`) | `caddy` (`:80`, `:8443`), `anipulse-hls-relay.service` (`127.0.0.1:8095`, `MemoryMax=128M`), `anipulse-bot.service` + 3 таймера (`shorts`, `moment`, `vk-post`), forced-command `/usr/local/sbin/anipulse-backup-recv` | Зеркало сайта и API под VPN; стриминг Kodik HLS по HMAC-SHA256 подписи (`/hls/*`); доставка мгновенных уведомлений владельцу в Telegram (`/internal/tg-notify`, IP ACL Москвы); приём off-site `*.json.gz.enc` в `/opt/anipulse/backups-moscow/` (`0600`, без ключа расшифровки); круглосуточная работа `AnimuPuls_TG` (`YOUTUBE_UPLOAD_PAUSED=1`, VK/TikTok активны). **Порт `:443` занят `xray` — никогда не трогать `xray` и не менять `https_port 8443`.** |

### Обязательные команды конвейера

```powershell
# 1. Быстрая диагностика локального окружения и охранных инвариантов (< 5 сек)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity

# 2. Строгая read-only проверка безопасности, прав (0600) и off-site бэкапов на обоих VPS
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -Strict -RemoteStat

# 3. Полный последовательный прогон всех проверок и тестов (Security -Strict -> Gateway -> TG Bot -> Web -> Android + остановка демона Gradle)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunTests

# 4. Сверка баг-репортов и крашей перед новой волной фиксов или повышением versionCode
ssh -o BatchMode=yes root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"

# 5. Read-only сверка отсутствия дрейфа между git и обоими серверами (28 файлов)
& "C:\Program Files\Git\bin\bash.exe" -c "HOST=anipulsetv.ru NL_HOST=anipulsetv.duckdns.org ./server/deploy/check-deploy-drift.sh"

# 6. Статусы и публикация в RuStore (с автоудалением старого черновика)
python e:\project\project\anime-app\scripts\rustore_publish.py --list
```

### Четыре синхронизируемых манифеста версий

При каждом повышении версии приложения все четыре файла обновляются атомарно:
1. [`app/build.gradle.kts`](../app/build.gradle.kts) (`versionCode`, `versionName`) — *защищённый файл, требует подтверждения владельца перед правкой*;
2. [`server/app-version.json`](../server/app-version.json) (`versionCode`, `versionName`);
3. [`server/deploy/app-version.json`](../server/deploy/app-version.json) (`versionCode`, `versionName`);
4. `../anipulse-web/src/lib/app-meta.ts` (`APP_VERSION`, `APP_UPDATED_DATE`, `APP_UPDATED_LABEL`).

---

## 2. Зафиксированное состояние проекта (20 декабря 2026, релиз `1.2.6`, `versionCode = 42`)

1. **Релиз `1.2.6 (сборка 42)` выкачен по всем 6 контурам**:
   - **OTA (`anipulsetv.ru`)**: `AniPulse-v1.2.6.apk` (`14,13 МБ`) и `/alapi/app-version` (`1.2.6 / 42`) в проде; сверка обоих VPS — `28/28`, расхождений `0`.
   - **Сайт (`anipulsetv.ru` и зеркало `:8443`)**: `anipulse-web@4602d07` в проде (включая Волну 2 безопасности и вкладку «История» `/my?tab=history`); `Build`, `Security Scan`, `Deploy to production`, `check-site` и `IndexNow` прошли без ошибок.
   - **Telegram (`@anipulsetv`, топик `⚡ Обновление` `#470`)**: опубликован релиз с APK (`message_id=693`), топик закрыт обратно.
   - **4PDA (`showtopic=1130694`, пост `#1`)**: обновлена шапка до `1.2.6 (42)` от `20.12.2026`, загружен APK (`attachment=36811224`), `1.2.5` перенесена в «Прошлые версии», `0` лишних вложений.
   - **RuStore (`com.anipulse.app`)**: `1.2.6 (42)` загружен и находится в статусе **`MODERATION`** (`version_id=2065043682`); активна `1.2.1` (`4,9★`, `21 оценка / 9 отзывов`, `1 тыс.+` установок). Готовый ASO-текст карточки подготовлен в [`docs/RUSTORE_ASO.md`](RUSTORE_ASO.md).
   - **Яндекс ТВ / YaOS (`dialogs.yandex.ru`)**: `1.2.6 (42)` загружен (`AniPulse-1.2.6-rustore-release.apk`) и находится в статусе **«на модерации»** (опубликована `1.2.1`, сборка `37`).
2. **Ключевые инженерные исправления волны `1.2.6` и инфраструктуры**:
   - **Шлюз (`gateway.js` `ef52d06`)**: добавлено автоматическое переключение запросов к `shikimori.io` (и запасным источникам метаданных/постеров) на NL-прокси с 5-минутным запоминанием при обрывах TLS ТСПУ — холодный SSR `/anime/{id}` ускорился с **`41,2 с` до `1,6 с`**, кэшированный — **`0,046 с`**; устранена главная причина сбоев `check-site` и `502` на некэшированных карточках.
   - **Расписание, часовые пояса и объединённые обновления**: выбор часового пояса (авто по устройству + МСК + зоны РФ/СНГ/UTC), строго 7-дневный календарь с сохранением уже вышедших за сегодня серий с меткой «Вышла», перевод календаря на `censored=false`, единая лента «Обновления» по всем студиям (AniLibria + календарь Shikimori за 72 ч с точным `shikimoriId`) синхронно в `gateway.js`, `anipulse-web` и `anime-app`.
   - **Android TV / Яндекс ТВ**: отказоустойчивый `Anime4KEglConfigChooser` в `Anime4KSurfaceView.kt` (устранён массовый краш `No config chosen` на телевизорах Яндекс ТВ и бюджетных GPU из прод-логов); исправлено двойное нажатие паузы на пульте (`PlayerScreen.kt`); убраны наползание вкладок «Расписание / Обновления» и скачки высоты карточек в «Порядке просмотра»; исправлен парсинг `null` в массивах Shikimori (`Киберпанк: Бегущие по краю` и аналоги).
   - **Веб, iOS 18 Safari и GEO**: атомарный CSS-бандл через `globals.css` и `sw.js v8` с `Cache-Control: no-cache, no-store, must-revalidate` (исправлен слетающий CSS на iOS 18 Safari); динамический `/llms-full.txt` (`src/app/llms-full.txt/route.ts`), Яндекс ТВ и часовые пояса на `/app`, `/android-tv` и `/llms.txt`; SSR-бюджеты `3,5 с` на `related/franchise`.
   - **Добровольная поддержка без рекламы**: месячный сбор серверов закрыт на **`3 250 / 3 000 ₽`** (`>100%`), активны 5 Хранителей (`Fnolix`, `Evgen`, `Bulyshev`, `vitaliy.zlobin`, `xyling`); добавлена подсказка про Chrome/Safari и VPN при 403 от ЮMoney во встроенном браузере Xiaomi.
3. **YouTube Shorts (`@AniPulseTvRu`, `300` подписчиков) и конвейер коротких видео**:
   - Автозалив YouTube API стоит на паузе (`YOUTUBE_UPLOAD_PAUSED=1`, `YT_AUTO_COMMENT=0`) для снятия среза показов в Shorts Feed; автопостинг в VK и TikTok продолжает работать ежедневно.
   - [`shorts/moment.py`](../../AnimuPuls_TG/shorts/moment.py) переделан под формулу топовых аниме-нарезок (`@kiranbnl`): цельные сцены **`45–58 с`**, полный экран **`9:16` (`1080×1920`)** без размытых полос и без концовки, контрастный цветокор + резкость, крупные пословные белые субтитры с толстой чёрной обводкой, полупрозрачный водяной знак `AniPulse` внизу и пустое описание YouTube.
   - Собрана первая пачка из 3 роликов в `AnimuPuls_TG/manual_shorts/` (`short_01.mp4` — `46 с`, `short_02.mp4` — `58 с`, `short_03.mp4` — `58 с`, шпаргалка `UPLOAD_GUIDE.txt`); `short_01.mp4` загружен владельцем вручную 20.12.2026.

---

## 3. Приоритетный план следующих шагов (точка продолжения)

1. **Четырёхволновой аудит и харденинг безопасности экосистемы (`20.12.2026`, ВЫПОЛНЕНО)**:
   - **Волна 1 (Шлюз, Edge, Caddy, systemd, бэкапы)**: сериализация мутаций `users.json` (`withUsersLock`), OAuth `__Host-oauth_bind` + cookie-связка, зарезервированные ники, `scrypt`-семафор и IPv6 `/64` rate-limiting, allowlist `CONNECT` и закрытие утечек сокетов в `kodik-redirect.js`, лимиты потоков и `anipulse-tg-notify-acl.caddy` на NL `/internal/tg-notify`, расширенный `ReadOnlyPaths`, `nodemailer@10.6.8` (`0` CVE), `AES-256-GCM` шифрование бэкапов (`/etc/anipulse/backup.key`) и ежедневная off-site репликация на NL (`/opt/anipulse/backups-moscow/`).
   - **Волна 2 (Веб и CI/CD)**: вынос `theme-init.js`, `sw-register.js`, `metrika-init.js` во внешние скрипты, `ym-hide-content`/`ym-disable-keys`, запрет `localStorage`-токена на same-origin и полная очистка при выходе/смене аккаунта, SSG/ISR + `Suspense` для `/watch/[id]/[ep]`, проверка MIME в `/og/poster/[id]`, `pnpm prune --prod` (`0` CVE), закрепление всех GitHub Actions по 40-символьному commit SHA и `semgrep==1.190.0` во всех 3 репозиториях.
   - **Волна 3 (`AnimuPuls_TG`)**: `/etc/anipulse/secrets` в `anipulse-vk-post.service` + межпроцессный `secret_lock` и атомарная запись секретов, `-tls_verify 1` для `ffmpeg`, `BytesIO` + `safe_fetch_bytes_aiohttp` для RSS/Reddit, отсев неканонических IPv4, модерация `/command`, подписей и `edited_message`, полный systemd sandboxing и `UMask=0077`.
   - **Волна 4 (Android / Android TV к будущему `1.2.7`, без правки защищённых файлов)**: `filterTouchesWhenObscured` + `setHideOverlayWindows(true)` + `"account"` в `SecureDialogWindow`, полная очистка `PlayerUiPrefs`/OkHttp-кэша/виджетов при `logout()`, лимит 2 ГБ в `DownloadManager.copyWithProgress`, failover-совместимый OTA-ссылка и `sha256` в `AppVersion`, сужение retry в `GatewayFailoverInterceptor`, `VISIBILITY_PRIVATE` в `EpisodeDownloadWorker`, редактирование `state=link.*` в `CrashReporter`, фикс `CVE-2026-102554` (`guava:33.7.2-android`), а также вкладка «История» (хронологический журнал просмотра по сериям в формате YouTube с группировкой по датам, поиском и синхронизацией удаления через `/alapi/sync` симметрично с вебом).
   - Постоянный автоматический гейт: `scripts\security-check.ps1 -Strict -RemoteStat` и `scripts\preflight.ps1 -RunSecurity -RunTests` (`0` ошибок, `0` предупреждений), `check-deploy-drift.sh` (`0` расхождений).
2. **YouTube Shorts — проверка выхода из реза показов (21–22 декабря)**:
   - Проверить через 24 часа в YouTube Studio аналитику ручного `short_01.mp4` (показы в **Ленте Shorts**, % досмотров, удержание в секундах).
   - Выложить вручную с мобильного приложения YouTube `short_02.mp4` (21–22 дек.) и `short_03.mp4` (23–24 дек.); если подача в Shorts Feed стабильно восстановится (>1–5 тыс. показов), оценить ручной/полуавтоматический режим выпуска через `scripts/build_manual_shorts_pack.py`.
3. **RuStore и Яндекс ТВ — постмодерационные действия по `1.2.6`**:
   - Как только `1.2.6 (42)` (`2065043682`) выйдет из `MODERATION` в RuStore: вставить обновлённый ASO-текст из [`docs/RUSTORE_ASO.md`](RUSTORE_ASO.md), обновить скриншоты телефона и ТВ под `1.2.6` и сделать короткий пост в `@anipulsetv` с просьбой оставить отзыв в RuStore (цель: с 9 до 30–50 отзывов для роста в поиске стора).
   - Подтвердить выход `1.2.6 (42)` в каталоге Яндекс ТВ и проверить отсутствие новых `No config chosen` крашей в `bug-report-store.js`.
4. **Продуктовая волна «Хранитель+» (без урезания базового плеера и без рекламы)**:
   - Согласовать с владельцем набор новых добровольных плюшек для Хранителей (без закрытия автопропуска/автопереключения): выбор акцентного цвета интерфейса, дополнительные анимированные рамки/баннер профиля, расширенная личная статистика (часы, жанры, тепловая карта), пакетная загрузка целого сезона офлайн и экспорт коллекции.
5. **Индексация и расширение `1080p`**:
   - Проверить индексацию обновлённых `/llms-full.txt`, `/app`, `/android-tv` и `/anime/{id}` в Яндекс Вебмастере и Google Search Console (теперь без 41-секундных таймаутов).

---

## 4. Архив выполненных релизов (`1.2.0` – `1.2.5`)

- [x] **Релиз `1.2.5` (`versionCode = 41`, 15.12.2026)**: 4-волновой аудит стабильности, безопасности и производительности; фикс краша выхода из Anime4K OpenGL и сброса `edge-to-edge`; перенос SQLCipher/офлайн-IO с main thread (`dagger.Lazy`); спойлеры и удаление комментариев, `genre_v2` в каталоге, синтаксис серий `1..24`, TV `Dialog` меню плеера; `byteLru` 128 МБ на шлюзе, закрытие утечки сокетов `hls-relay`, строгий `POST /alapi/auth/logout`; свод форума `@anipulsetv` к 5 закреплённым топикам, фикс ложных срабатываний антимата/антиспама.
- [x] **Релиз `1.2.4` (`versionCode = 40`, 15.12.2026)**: HTTP-прокси `CONNECT` failover в `GatewayFailoverInterceptor.kt` (проверено вживую под прокси), TV фокус `↓` с плашек пропуска сразу на таймлайн, системные отступы Android 15+, возврат комментариев одиночных тайтлов; полная стабилизация мобильной вёрстки сайта (`375×540` / iPhone SE / `createPortal` для модалок и меню «В список»).
- [x] **Релиз `1.2.3` (`versionCode = 39`, 14.12.2026)**: реформа Telegram-форума (2–3 поста/день + нативные `send_poll`), 4-секундный VPN-фейловер, перемотка стрелками на выделенном таймлайне Google TV (`10 с → 30 с → 60 с`), клик по карточке Хранителя -> публичный профиль, прогресс-бар сбора на серверы и ранг «Старший Хранитель».
- [x] **Релиз `1.2.2` (`versionCode = 38`, 13–14.12.2026)**: NL HTTPS-зеркало `:8443` + HMAC-подписанный HLS-ретранслятор Kodik + Cloudflare US rewrite для AniLiberty; `GatewayFailoverInterceptor.kt` и same-origin `/alapi/` на вебе; закрытие 32 крашей и 3 TV-правок; браузерная POST-форма ЮMoney, HMAC-SHA256 `sign`, Telegram-алерты о донатах, `MemoryMax=512M` и `bug-report-store.js`.
- [x] **Релиз `1.2.1` (`versionCode = 37`, 13.12.2026)**: «Хранители AniPulse» (4 векторные анимированные рамки, 17-й медальон `patron`, QR на ТВ), серверный каталог-индекс `anilibria-match.js` для `1080p`, автопропуск эндинга, офлайн-загрузки серий на Android и Android TV; выход `1.2.1` в RuStore и Яндекс ТВ.
- [x] **Релиз `1.2.0` (`versionCode = 36`, 12.2026)**: редизайн Obsidian Cinema, 12 аниме-аватаров, точное число серий по озвучкам в `/alapi/kodik-dubs`, бейдж «Новая серия», клиентский шейдер `Anime4K` (WebGL2 + OpenGL ES 2.0), подписки `/sub` и запуск конвейера Shorts.
