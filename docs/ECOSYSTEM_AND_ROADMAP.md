# Паспорт экосистемы и план работ AniPulse

Сводный документ, связывающий три репозитория и два боевых узла платформы **AniPulse** в единый инженерный конвейер и фиксирующий приоритетный план работ от актуальной точки старта — релиза **`1.2.3` (`versionCode = 39`, 14 декабря 2026)**.

---

## 1. Состав экосистемы, инфраструктура и конвейеры проверки

### Репозитории

| Репозиторий | Назначение | Основная ветка | Автотесты и локальный гейт | CI / Security в GitHub Actions | Профильные скиллы |
|---|---|---|---|---|---|
| [`anime-app`](../README.md) | Android / Планшеты / Android TV (`app/`) + API-шлюз `/alapi/*` и HLS-ретранслятор (`server/`) | `main` | `node --test "server/tests/*.test.js"` (94 теста), `./gradlew testDirectDebugUnitTest` (75 тестов) | `ci.yml`, `security.yml` (Gitleaks, Semgrep Kotlin/Android, NPM Audit, Trivy) | `anipulse-qa-devices`, `anipulse-release-deploy` |
| `../anipulse-web` | Боевой сайт `https://anipulsetv.ru` и зеркало `:8443` (Next.js 16.4, React 19, Tailwind CSS 4, `hls.js`) | `master` | `npm run check` (`eslint --max-warnings=0 && tsc --noEmit`), `npm run build`, `npm run check:site` | `ci.yml`, `docker-publish.yml` (BuildKit GHA cache), `deploy.yml`, `security.yml` | `anipulse-parity` |
| `../AnimuPuls_TG` | Telegram Forum-бот, VK-автопостинг и конвейер YouTube Shorts / VK Клипов / TikTok | `main` | `.\.venv\Scripts\python.exe -m pytest tests -m "not network" -q` (404 теста) | `ci.yml` (Python 3.12/3.13 + LF/bash check), `security.yml` (Gitleaks, Semgrep Python, Trivy) | `anipulse-tg-ops` |

### Боевые узлы (двухсерверная схема)

| Узел | Публичный вход | Сервисы и порты | Назначение и ограничения |
|---|---|---|---|
| **Основной VPS (Москва)** | `https://anipulsetv.ru` (`:80`, `:443`) | Docker `anipulse-web-web-1` (`127.0.0.1:8091`), `anipulse-gateway.service` (`127.0.0.1:8090`, `MemoryMax=512M`), `anipulse-backup.timer` (`03:40 UTC`), `caddy` | Основной SSR-фронтенд, API-шлюз `/alapi/*`, JSON-базы пользователей/синхронизации/донатов, приём баг-репортов (`bug-report-store.js`), ежедневные сжатые бэкапы (14 снимков `0600` в `/opt/anipulse/backups`). На сервере также работают соседние проекты в общем `Caddyfile`. |
| **Edge-зеркало и бот-VPS (Нидерланды)** | `https://anipulsetv.duckdns.org:8443` (`:80` -> `:8443`) | `caddy` (`:80`, `:8443`), `anipulse-hls-relay.service` (`127.0.0.1:8095`, `MemoryMax=128M`), `anipulse-bot.service` + 4 таймера (`shorts`, `moment`, `vk-post`, `comments`) | Зеркало сайта и API для обхода проблем `.ru` DNS и `geoip:ru` при работе под VPN; стриминг Kodik HLS по HMAC-SHA256 подписи (`/hls/*`); доставка мгновенных уведомлений владельцу в Telegram (`/internal/tg-notify`); круглосуточная работа `AnimuPuls_TG`. **Порт `:443` занят `xray` — никогда не трогать `xray` и не менять `https_port 8443`.** |

### Обязательные команды конвейера

```powershell
# 1. Быстрая диагностика локального окружения (< 2 сек): память ОС, git-статус, хуки, LF, синхронность 4 манифестов версий
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1

# 2. Полный последовательный прогон всех тестов (Gateway -> TG Bot -> Web -> Android + остановка демона Gradle)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunTests

# 3. Сверка баг-репортов и крашей перед новой волной фиксов или повышением versionCode
ssh -o BatchMode=yes root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"

# 4. Read-only сверка отсутствия дрейфа между git и обоими серверами (24 файла)
# Запускать через Git Bash из корня anime-app (HOST=anipulsetv.ru, опционально NL_HOST=<хост NL VPS>):
& "C:\Program Files\Git\bin\bash.exe" -c "HOST=anipulsetv.ru ./server/deploy/check-deploy-drift.sh"
```

### Четыре синхронизируемых манифеста версий

При каждом повышении версии приложения все четыре файла обновляются атомарно:
1. [`app/build.gradle.kts`](../app/build.gradle.kts) (`versionCode`, `versionName`) — *защищённый файл, требует подтверждения владельца перед правкой*;
2. [`server/app-version.json`](../server/app-version.json) (`versionCode`, `versionName`);
3. [`server/deploy/app-version.json`](../server/deploy/app-version.json) (`versionCode`, `versionName`);
4. `../anipulse-web/src/lib/app-meta.ts` (`APP_VERSION`, `APP_UPDATED_DATE`, `APP_UPDATED_LABEL`).

---

## 2. Зафиксированная точка старта (14 декабря 2026, релиз `1.2.3`, `versionCode = 39`)

1. **Нагрузка и запас мощности**: `8 362` установки (`5 366` веб, `2 996` Android/TV), `872` DAU (`634` приложение, `238` сайт), `1 257` часов просмотра в сутки, пиковый онлайн `91` зритель, `454+` зарегистрированных аккаунтов. После подъёма `MemoryMax` шлюза со `150M` до `512M` московский VPS (доступно `~1.8 ГБ` свободной RAM, CPU `~10%`) держит `300–500` одновременных зрителей без троттлинга cgroup.
2. **Двухконтурный доступ с VPN и без VPN**:
   - Прямой трафик из РФ на `anipulsetv.ru` идёт напрямую в российские CDN видео без нагрузки на канал серверов.
   - Трафик через зеркало `https://anipulsetv.duckdns.org:8443` (и фейловер `GatewayFailoverInterceptor.kt` в APK `1.2.2`) аутентифицируется заголовком `X-Anipulse-Edge-Secret` с передачей реального IP клиента (`X-Anipulse-Client-IP`) и проверкой кэша до строгого IP-лимита; потоки AniLiberty переписываются на `cache.libria.fun` (Cloudflare US, `0` трафика VPS), а потоки Kodik — на HMAC-подписанные ссылки `/hls/<exp>/<sig>/...` через `anipulse-hls-relay`.
   - Веб-клиент переведён на same-origin `/alapi/` в браузере, благодаря чему сайт идентично работает на основном домене и любом зеркале.
3. **Экосистема добровольной поддержки («Хранители AniPulse», строго без рекламы)**:
   - Оплата ЮMoney (`/alapi/donate/pay`) отправляет POST-форму напрямую из браузера пользователя (исправлен пустой блок «Откуда» в авторизованных кошельках); вебхук поддерживает HMAC-SHA256 `sign` (ЮMoney 2026) и SHA-1 `sha1_hash`, идемпотентен по `operation_id` и шлёт мгновенные уведомления в Telegram владельцу и в колокольчик админки.
   - Синхронизированы 4 векторные анимированные аниме-рамки (`kitsune`, `sakura`, `neon`, `crimson`), 17-й медальон `patron`, лента Хранителей на Главной, мгновенное обновление выбранной рамки (`Cache-Control: no-store`), QR-оплата для Android TV и ненавязчивое окно благодарности без блокировки просмотра.
4. **Качество клиентов и аналитика**:
   - В `1.2.2` закрыты 32 краша из прод-репортов и 3 дефекта навигации Android TV; на сайте исправлена карусель `HomeHero` (автопрокрутка 7 с, прогресс-бар, стрелки, свайп, кликабельные точки).
   - В `analytics-store.js` и на сайте запущена атрибуция первых источников трафика (`source` + `deviceType`); клиентская часть Android (`ClientTelemetry.kt`) смержена в `main` и готова к включению в `1.2.3`.
5. **Статус релизных площадок**:
   - **Сайт `anipulsetv.ru` и зеркало `:8443`**: `1.2.3` в проде (`check:site` — 0 ошибок; добавлен прогресс-бар сбора на серверы, «Старший Хранитель», резервный кошелёк ЮMoney и `image` в JSON-LD `/app` и `/android-tv`).
   - **OTA (`/alapi/app-version`, `/alapi/apk`), 4PDA (`showtopic=1130694`) и Telegram (`@anipulsetv`, `⚡ Обновление`, через `scripts/publish_release.py`)**: опубликован подписанный `AniPulse-1.2.3-direct-release.apk` (`versionCode = 39`).
   - **RuStore (`version_id = 2065024520`) и Яндекс ТВ**: сборка `1.2.1` (`versionCode = 37`) всё ещё на модерации; подписанный `AniPulse-1.2.3-rustore-release.apk` собран и готов к отправке сразу после завершения модерации `1.2.1`.
6. **Нулевой дрейф и защита данных**: включён `anipulse-backup.timer` в Москве, исправлены оба пайплайна GitHub Actions (`ci.yml` в `anime-app` и `defusedxml` для Semgrep в `AnimuPuls_TG`), `check-deploy-drift.sh` покрывает все 24 боевых файла на обоих серверах.

---

## 3. Приоритетный план дальнейших работ

> *Порядок шагов в `update_steps` всегда соблюдается хронологически: волна -> подзадача -> верификация.*

### Волна 1. Реформа Telegram-форума: анти-спам и живое общение (`AnimuPuls_TG`) — **выполнено и в проде (14.12.2026)**

- [x] **1.1. Сокращение частоты постинга до 2–3 постов в сутки (`bot/topics_config.py`, `bot/posters/scheduler.py`)**: отключены 6 шумных роботизированных слотов (ежедневные RSS/Reddit/дубли расписания), оставлено 7 выверенных слотов (`16` публикаций в неделю, максимум `3` в день, снижение шума на `62%`) при полном сохранении рассылки `/sub` и команд `/schedule`, `/recommend`, `/top`.
- [x] **1.2. Нативные опросы Telegram (`send_poll`) и живые подводки (`bot/posters/polls.py`, `bot/formatters/*`)**: добавлены неанонимные опросы с SQLite-антидублем — оценка свежей серии топового онгоинга (`вт/чт/сб 20:30`), еженедельная «Битва онгоингов недели» (`вс 19:30`) и ротируемый банк из 16 живых вопросов сообщества и голосований по AniPulse (`пн/чт 19:30`).
- [x] **1.3. Тесты и выкладка на NL VPS**: добавлены тесты `tests/test_community_polls.py` (`398/398` офлайн pytest пройдены), изменения выкачены в `/opt/anipulse/AnimuPuls_TG` (`7f5ccfd`), `xray`, `caddy`, `anipulse-hls-relay` и `anipulse-bot` работают штатно.

---

### Волна 2. Быстрый VPN-фейловер, перемотка на Google TV и профиль Хранителя (`anime-app` `1.2.3`)

- [x] **2.1. Быстрый 4-секундный VPN-фейловер (`GatewayFailoverInterceptor.kt`, `NetworkModule.kt`, `Api.kt`)**: первичный `connectTimeout` для `anipulsetv.ru` сокращён до `4 с` (при сохранении `10 с` на зеркале и CDN), добавлен безопасный фейловер `POST /alapi/sync`, `POST /alapi/analytics/heartbeat` и любых `POST` при `connect timeout` до отправки тела; `Api.activeOrigin()` автоматически переводит оплату ЮMoney и QR-код ТВ на `:8443` под VPN.
- [x] **2.2. Неблокирующий старт Главной и переход в профиль Хранителя (`HomeViewModel.kt`, `HomeScreen.kt`, `UserCardSheet.kt`)**: облачный `syncAll()` переведён в параллельный фон; клик по карточке Хранителя на Главной теперь открывает его публичный профиль `UserCardSheet` (как на сайте), убрана двойная рамка вокруг аватара Хранителя.
- [x] **2.3. Перемотка видео пультом Google TV / Android TV (`PlayerScreen.kt`, `TvSeekHelper.kt`)**: исправлена жалоба пользователей Google TV — добавлены кнопки `-10 с` / `+10 с` в центре HUD, прямая перемотка `←` / `→` прямо на сфокусированной полосе прогресса (`Slider`) с прогрессивным ускорением при удержании (`10 с -> 30 с -> 60 с`), индикатор целевого времени и подсказка управления с пульта (`75/75` JUnit + `lintDirectDebug` пройдены).
- [x] **2.4. Сборка и публикация релиза `1.2.3` (`versionCode = 39`)**: подняты все 4 манифеста, собраны подписанные `directRelease` + `rustoreRelease` (включая `ClientTelemetry.kt`), обновлены сайт, OTA, 4PDA и Telegram (`AnimuPuls_TG/scripts/publish_release.py` через Bot API).
- [ ] **2.5. Отправка `1.2.3` в RuStore и Яндекс ТВ**: загрузить готовый `AniPulse-1.2.3-rustore-release.apk` сразу после выхода `1.2.1` (`37`) из модерации.

---

### Волна 3. Полировка контура меценатов, аналитика Shorts и поисковый трафик (SEO / GEO)

- [x] **3.1. Шкала оплаты серверов, ранг «Старший Хранитель» и прямой перевод ЮMoney (`server/donate.js`, `gateway.js`, `anipulse-web`, `anime-app`)**:
  - На шлюзе (`94/94` теста, выкачен в прод) добавлен агрегированный расчёт месячной цели серверов (`monthlyCollectedRub` / `monthlyGoalRub` / `monthlyPercent`, без раскрытия персональных сумм), ранг `legend` (`1000+ ₽`, сортировка первыми, золотой значок «Старший Хранитель» / «Хранитель+`) и возврат `successURL` на зеркало `:8443` при оплате под VPN.
  - Симметрично на сайте (`/support`, Главная) и в Android/TV (`DonateSupport.kt`, `HomeScreen.kt`) добавлены шкала оплаты серверов месяца и раскрываемый блок резервного прямого перевода на кошелёк ЮMoney с кнопкой копирования номера.
- [ ] **3.2. Замер удержания обновлённого формата Shorts (`AnimuPuls_TG` / YouTube Studio)**: через 5–7 дней после накопления 10–14 роликов нового формата (`11–20 с`, бесшовный цикл, субтитры в кадре) сверить досмотры и переходы по `/go/yt`, `/go/tt`, `/go/vk`.
- [ ] **3.3. Вебмастер, Search Console и расширение `1080p`**: подтвердить права и отправить `https://anipulsetv.ru/sitemap.xml` в Яндекс Вебмастер и Google Search Console; провести аудит дополнительных легальных внешних CDN-источников `1080p` HLS без хранения видеофайлов на VPS.

---

## 4. Выполненные вехи (архив `1.2.0` – `1.2.2`)

- [x] **Релиз `1.2.2` (`versionCode = 38`, 13–14.12.2026)**: NL HTTPS-зеркало `:8443` + HMAC-подписанный HLS-ретранслятор Kodik + Cloudflare US rewrite для AniLiberty; `GatewayFailoverInterceptor.kt` и same-origin `/alapi/` на вебе; закрытие 32 крашей и 3 TV-правок; браузерная POST-форма ЮMoney, HMAC-SHA256 `sign`, Telegram-алерты о донатах, мгновенная смена рамок, ремонт карусели `HomeHero`, атрибуция источников `source`/`deviceType`, `MemoryMax=512M` и `bug-report-store.js`.
- [x] **Релиз `1.2.1` (`versionCode = 37`, 13.12.2026)**: контур «Хранители AniPulse» (4 векторные анимированные рамки, 17-й медальон `patron`, лента на Главной, QR на ТВ, окно «5 серий без рекламы»), серверный каталог-индекс `anilibria-match.js` для честного `1080p`, тосты достижений, автопропуск эндинга, офлайн-загрузки серий на Android TV; отправка `1.2.1` на модерацию в RuStore и Яндекс ТВ.
- [x] **Релиз `1.2.0` (`versionCode = 36`, 12.2026)**: редизайн Obsidian Cinema, 12 аниме-аватаров, точное число серий по каждой студии озвучки в `/alapi/kodik-dubs`, явный `404` при отсутствии серии в озвучке, бейдж «Новая серия», экран завершения сезона «Что смотреть дальше», клиентский риалтайм-шейдер `Anime4K` (WebGL2 + OpenGL ES 2.0), подписки `/sub` и inline-режим в боте, перевод YouTube OAuth в `In production` и запуск конвейера 2 Shorts/сутки.
