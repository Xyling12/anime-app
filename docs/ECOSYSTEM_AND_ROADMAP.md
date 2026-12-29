# Паспорт экосистемы и план работ AniPulse

> Перед работой открой [актуальную очередь и ограничения](STABILIZATION.md), [план Q1–Q8](QUALITY_PLAN.md) и [карту продукта](PRODUCT_INVENTORY.md). Прежние результаты относятся к указанным в них ревизиям. Метка NL в исторических примерах относится к перенесённому в Германию узлу. Во время паузы APK пропусти команды, затрагивающие Android, и полные прогоны с Gradle.

> **Текущая очередь после аудита** — [план стабилизации](STABILIZATION.md). Ниже сохранён исторический срез 25 декабря. Версии магазинов, статусы модерации и результаты прогонов сверять заново.

Сводный документ, связывающий три репозитория и два боевых узла платформы **AniPulse** в единый инженерный конвейер и фиксирующий актуальное состояние проекта на **25 декабря 2026**: закрыты все `12/12` блоков мастер-плана [`docs/FULL_AUDIT_PLAN.md`](FULL_AUDIT_PLAN.md) (Волны A + B + C) и все P2-хвосты, релиз **`1.2.8 (44)`** проверен на физическом `MiTV-AYFR0` (Android 14, `armeabi-v7a`, `86,8 МБ PSS`, `0` крашей) и опубликован на OTA, вебе (`anipulse-web@3dc69ab`), Telegram (`@anipulsetv`, `#470`, `message_id=729`) и 4PDA (`showtopic=1130694`, `id=36853229`); ожидают дозаливки **Яндекс ТВ** (после 2FA) и **RuStore** (после завершения модерации `1.2.7 / 43`).

---

## 1. Состав экосистемы, инфраструктура и конвейеры проверки

### Репозитории

| Репозиторий | Назначение | Основная ветка | Автотесты и локальный гейт | CI / Security в GitHub Actions | Профильные скиллы |
|---|---|---|---|---|---|
| [`anime-app`](../README.md) | Android / Планшеты / Android TV / Яндекс ТВ (`app/`) + API-шлюз `/alapi/*` и HLS-ретранслятор (`server/`) | `main` | `node --test "server/tests/*.test.js"` (151 тест), `./gradlew testDirectDebugUnitTest` + `testRustoreDebugUnitTest`, глобальный QA [`docs/GLOBAL_QA_SPEC.md`](GLOBAL_QA_SPEC.md), 12-блочный аудит [`docs/FULL_AUDIT_PLAN.md`](FULL_AUDIT_PLAN.md) | `ci.yml`, `security.yml` (публичный репо — бесплатный GitHub Actions: Gitleaks, Semgrep, NPM Audit, Trivy Gradle) | `anipulse-qa-devices`, `anipulse-release-deploy`, `anipulse-security`, `anipulse-full-audit` |
| `../anipulse-web` | Боевой сайт `https://anipulsetv.ru` и зеркало `:8443` (Next.js 16.4, React 19, Tailwind CSS 4, `hls.js`, строго `pnpm`) | `master` | `pnpm run check` (`eslint --max-warnings=0 && tsc --noEmit`), `cache-prune.test.mjs` (`3/3`), `pnpm run audit:prod`, `pnpm run test:e2e` (65/65, 5 экранов), `pnpm run deploy:moscow` (локальный деплой + `check:site` + IndexNow) | Переведён на ручной `workflow_dispatch:` (приватный репо, основной конвейер — `scripts/deploy_moscow.ps1`) | `anipulse-parity` |
| `../AnimuPuls_TG` | Telegram Forum-бот (5 топиков), VK-контур (`vk.ru/anipulsetv_ru`: 24/7 бот, карточки, клипы) и YouTube Shorts / TikTok | `main` | `scripts\preflight.ps1 -StrictUx -StrictVk` (`507` pytest + `53` TG UX + `37` VK strict), `scripts\deploy_nl_vps.ps1` и `scripts\set_gemini_key.py --sync-nl` | Переведён на ручной `workflow_dispatch:` (приватный репо, основной конвейер — `preflight.ps1` + `deploy_nl_vps.ps1`) | `anipulse-tg-ops` |

### Боевые узлы (двухсерверная схема)

| Узел | Публичный вход | Сервисы и порты | Назначение и ограничения |
|---|---|---|---|
| **Основной VPS (Москва)** | `https://anipulsetv.ru` (`:80`, `:443`) | Docker `anipulse-web-web-1` (`127.0.0.1:8091`), `anipulse-gateway.service` (`127.0.0.1:8090`, `MemoryMax=512M`), `anipulse-backup.timer` (`03:40 UTC`), `anipulse-backup-sync.timer` (`03:55 UTC`), `caddy` | Основной SSR-фронтенд, API-шлюз `/alapi/*` (с автопереключением Shikimori/метаданных на NL-прокси при обрывах TLS ТСПУ), JSON-базы (`0600`), приём баг-репортов (`bug-report-store.js`), ежедневные `AES-256-GCM` бэкапы (`/etc/anipulse/backup.key` `0440`, 14 снимков `*.json.gz.enc` `0600`) с off-site репликацией на NL. |
| **Edge-зеркало и бот-VPS (Нидерланды)** | `https://anipulsetv.duckdns.org:8443` (`:80` -> `:8443`) | `caddy` (`:80`, `:8443`), `anipulse-hls-relay.service` (`127.0.0.1:8095`, `MemoryMax=128M`), `anipulse-bot.service`, `anipulse-vk-bot.service` (`MemoryMax=256M`) + 3 таймера (`shorts`, `moment`, `vk-post`), forced-command `/usr/local/sbin/anipulse-backup-recv` | Зеркало сайта и API под VPN; стриминг Kodik HLS по HMAC-SHA256 подписи (`/hls/*`); доставка мгновенных уведомлений владельцу в Telegram (`/internal/tg-notify`, IP ACL Москвы); приём off-site `*.json.gz.enc` в `/opt/anipulse/backups-moscow/` (`0600`, без ключа расшифровки); круглосуточная работа TG и VK ботов + автопостинг `AnimuPuls_TG` (`YOUTUBE_UPLOAD_PAUSED=1`, VK/TikTok активны). **Порт `:443` занят `xray` — никогда не трогать `xray` и не менять `https_port 8443`.** |

### Обязательные команды конвейера

```powershell
# 1. Быстрая диагностика локального окружения, безопасности, бренда и базы техдолга (< 5 сек)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunAuditBaseline

# 1.1 Read-only телеметрия аудита: монолиты, гигиена репо, контракты API, паритет ассетов, DNS и размеры JSON на VPS
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\audit-baseline.ps1 -Remote -JsonOut e:\project\project\anime-app\qa-report\audit-baseline.json

# 2. Строгая read-only проверка безопасности, прав (0600) и off-site бэкапов на обоих VPS
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -Strict -RemoteStat

# 3. Полный последовательный прогон всех проверок и тестов (Security -Strict -> Gateway -> TG Bot -> Web -> Android + остановка демона Gradle)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunSecurity -RunTests

# 4. Сверка баг-репортов и крашей перед новой волной фиксов или повышением versionCode
ssh -o BatchMode=yes root@anipulsetv.ru "node /opt/anipulse/bug-report-store.js --days 30"

# 5. Read-only сверка отсутствия дрейфа между git и обоими серверами (35 файлов)
& "C:\Program Files\Git\bin\bash.exe" -c "HOST=anipulsetv.ru NL_HOST=anipulsetv.duckdns.org ./server/deploy/check-deploy-drift.sh"

# 5.1 Локальный CI + выкатка anipulse-web на Moscow VPS (без GitHub Actions)
Set-Location e:\project\project\anipulse-web; pnpm run deploy:moscow

# 5.2 Безопасная ротация Gemini API key (DPAPI локально + NL VPS 0600, ввод скрыт)
e:\project\project\AnimuPuls_TG\.venv\Scripts\python.exe e:\project\project\AnimuPuls_TG\scripts\set_gemini_key.py --sync-nl

# 6. Живая read-only канарейка потоков, расписания МСК и RU/NL зеркала (:8443)
node e:\project\project\anime-app\scripts\qa-canary.mjs --read-only

# 7. Единый глобальный QA (Preflight -> Канарейка -> Web Playwright 5 экранов -> BlueStacks -> HTML-отчёт)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\global-qa.ps1

# 8. Безопасный D-pad прогон физического Android TV (дома, по Wi-Fi ADB)
python e:\project\project\anime-app\scripts\android_qa_runner.py --mode tv --serial <IP:PORT>

# 9. Статусы и публикация в RuStore (с автоудалением старого черновика)
python e:\project\project\anime-app\scripts\rustore_publish.py --list
```

### Пять синхронизируемых манифестов версий

При каждом повышении версии приложения все пять файлов обновляются атомарно:
1. [`app/build.gradle.kts`](../app/build.gradle.kts) (`versionCode`, `versionName`) — *защищённый файл, требует подтверждения владельца перед правкой*;
2. [`server/app-version.json`](../server/app-version.json) (`versionCode`, `versionName`);
3. [`server/deploy/app-version.json`](../server/deploy/app-version.json) (`versionCode`, `versionName`);
4. [`server/package.json`](../server/package.json) (`version`);
5. `../anipulse-web/src/lib/app-meta.ts` (`APP_VERSION`, `APP_UPDATED_DATE`, `APP_UPDATED_LABEL`).

---

## 2. Зафиксированное состояние проекта (21 декабря 2026)

1. **Волна `AniPulse Plus` (`PULSE+`) + «Хранитель» + полировка экосистемы — все 3 волны и TV QR-вход готовы**:
   - **Шлюз (`anime-app/server`, Москва, 116/116 тестов, 0 drift)**: разделение статусов «Хранитель» (донат от `500 ₽` навсегда, «Старший Хранитель» от `1 000 ₽`) и `AniPulse Plus` (`100 ₽ / 30 дн.`, `270 ₽ / 90 дн.`, `990 ₽ / 365 дн.`), ступенчатые цели (`3 000 → 6 000 → 10 000 ₽`), ЮMoney Quickpay + HMAC-вебхук, авто-триал 3 дня за 7 дней стрика, API палитр/обложек/импорта Shikimori/закладок моментов (с изоляцией по семейным профилям), «Смотреть вместе» (`watch-party.js`), семейные профили, аналитика/подборки/голосование (`wave3.js`), привязка Telegram + тест пуша (`/alapi/auth/tg-test`), QR-вход для Android TV (`/alapi/auth/tv-code`, `tv-poll`, `tv-approve`), фолбэк многосезонных онгоингов/донхуа по цепочке приквелов Kodik (`ap_ep_offset`, например «Пожиратель звёзд 3–4»), миграция VK ID OAuth на `id.vk.ru`.
   - **Сайт (`anipulse-web@5ad2591`, LIVE на `anipulsetv.ru` и `:8443`)**: единая студия оформления `PlusAppearanceEditor` в `/plus?tab=style#supporter-frames` (палитры + `OLED Black` с 15-с примеркой, обложка, рамки), облегчённая витрина оплаты `/support` без дублей настроек, разгруженная навигация (5 вкладок в мобильном баре, компактный сайдбар, `aria-label` для иконочного rail на планшете, фикс переполнения `/my` на `768px`, футер без повторяющегося баннера на каждой странице), страница подтверждения QR-входа на ТВ (`/tv`), «Смотреть вместе», сторис-итоги `9:16`, история просмотра (`/my?tab=history`), полный Playwright-контур (`62/62 PASS`, `check:site` — `0` ошибок).
   - **Android / Android TV (`anime-app`)**: `PlusHubScreen.kt` (4 вкладки `FlowRow`, `ON_RESUME`, кликабельные закладки моментов с прямым переходом на таймкод, загрузка своей обложки `960×320`, экспорт коллекции в JSON/CSV), честный ночной/приглушённый режим плеера (`dim`/`night`/`cinema`), QR-вход с телефона на Android TV (`Яндекс`/`VK`/почта) + `KeyboardActions` и показ пароля в `AuthDialog`, пакетная загрузка сезона, «Смотреть вместе», семейные профили, аналитика `9:16`, вкладка «История» и Волна 4 безопасности. Релиз **`1.2.7 (43)`** опубликован на OTA/вебе/Telegram/4PDA; в RuStore на модерации, на Яндекс ТВ опубликована **`1.2.6 (42)`** (`1.2.7 (43)` отправлена на модерацию).
2. **Полная реформа Telegram (`AnimuPuls_TG@9f5ac11`, LIVE на NL VPS)**:
   - **Бот `@anipulsetv_bot`**: профиль (`AniPulse`, `About`, «Что умеет бот?`) и меню команд (`private=10`, `group=1`) синхронизируются автоматически при старте ([`bot/telegram_client.py`](../../AnimuPuls_TG/bot/telegram_client.py)); включён **inline-поиск** (`supports_inline_queries: True`); интерактивные `cb:*` меню, текстовый поиск в ЛС, живое `/schedule` по МСК, реальный `/top`, многосезонный выбор `/sub`, привязка `/link`, PNG-визитка `/card`, авто-теги `PULSE+` / `Хранитель`, личные пуши серий по озвучке, автоудаление предупреждений модерации через `15 с`.
   - **Супергруппа `@anipulsetv`**: название **`AniPulse`**, актуальное описание, HTML-правила `v2.0` (`#705`) с кнопками в закрытом топике `📌 Правила` (`#7`). Ветка `💬 Общение и тайтлы` очищена до **0 автопостов бота** (чистый живой чат), все 5 слотов расписания (релизы, неделя, анонсы + 2 опроса в неделю — Чт и Вс) живут в `🆕 Релизы и расписание`.
   - **Локальный конвейер и деплой**: `scripts/preflight.ps1 -StrictUx -StrictVk` (`462` pytest + `53` TG UX + `37` VK strict, также интегрирован в CI и общий `anime-app/scripts/preflight.ps1`) и безопасный скрипт выкатки `scripts/deploy_nl_vps.ps1` (исключает `data/`/`logs/` из `tar`, автоматически перезапускает и проверяет оба бота, не трогает `xray`/`caddy`/`anipulse-hls-relay`).
3. **Полный перезапуск VK-сообщества `vk.ru/anipulsetv_ru` (`243856588`) и 24/7 ВК-бот (Волны 1–3 LIVE на NL VPS)**:
   - **Интерактивный ВК-бот (`vk_bot/`, `anipulse-vk-bot.service`, Bots Long Poll `v5.199`, `vk-community-token.json` `0600`)**: проверен вживую в `vk.me/anipulsetv_ru` — клавиатура из 7 кнопок, выдача аниме с постером по коду клипа (`101+`), поиск по каталогу, живое расписание `МСК`, подбор по жанрам, топ, личные подписки на новые серии в ЛС ВК и антиспам-автоответчик в комментариях (`wall_reply_new`).
   - **Автопостинг, клипы и визуальные карточки (`shorts/vk_cards.py`, `shorts/vk_clip_codes.py`, `shorts/vk_autopost.py`, `shorts/vk_uploader.py`)**: изолированы VK-подписи/теги от YouTube (убраны `#shorts` и «Название в ТГ в профиле»), добавлен реестр кодов клипов, генератор Obsidian Cinema карточек и 4-слайдовых каруселей (`1080×1080`, SSRF-защита через `bot/net_security.py`), фильтр старых переозвучек, ритм 5 постов/неделю (`anipulse-vk-post.timer`), расширен `vk-clips-token` до `photos + wall` с авто-обновлением при `error 5` и ретраем пустых ответов VK CDN.
   - **Витрина и очистка**: старая пустая тестовая группа `vk.ru/anipulsetv` (`240882001`) переведена в «Частное» и полностью удалена из `.env`/кода; в `vk.ru/anipulsetv_ru` обновлены Сайт, Описание, 3 плитки Меню, 2 Обсуждения и закреплённый пост `id=134` с баннером `1280×720` (`atts=['photo']`). Письмо в `devsupport@corp.vk.com` по звонку-сбросу YOTA (`*6860`) повторно отправлено напрямую с `marc.1010@yandex.ru` со скриншотом.
4. **Релиз `1.2.7 (сборка 43, 22 декабря 2026)`**:
   - Единый срочный статус **«Хранитель»**, компактный профиль со складными разделами, объявления и фоновые уведомления с VPS (WorkManager без Google/Firebase), QR-вход на Android TV, пакетная загрузка до 12 серий, «Смотреть вместе», семейные профили, история просмотра и полный аудит SEO/GEO/CWV/безопасности.
   - **OTA (`anipulsetv.ru`)**, веб, **Telegram (`@anipulsetv`, `#470`, `message_id=719`)** и **4PDA (`showtopic=1130694`, вложение `36834361`)** — опубликованы на `1.2.7 (43)`.
   - **RuStore (`com.anipulse.app`, `version_id=2065054031`)** — отправлена `1.2.7 (43)` на модерацию вместе с обновлённым ASO (`shortDescription` + `fullDescription` из [`docs/RUSTORE_ASO.md`](RUSTORE_ASO.md), без упоминаний VPN/прокси/зеркал); предыдущая `1.2.6` была отклонена модератором по п. 6.4 за фразу про VPN/прокси в «Что нового». Все **`11/11`** отзывов RuStore отвечены через API; в [`scripts/rustore_publish.py`](../scripts/rustore_publish.py) встроен автоматический фильтр стоп-слов п. 6.4.
   - **Яндекс ТВ (`dialogs.yandex.ru/developer/tv-apps`)** — `1.2.6 (42)` опубликована (`42 • 23/12/26`, закрывает краш Anime4K на ТВ), следом `1.2.7 (43)` с обновлённым описанием (`55` + `1 757` симв.) отправлена на модерацию.
5. **YouTube Shorts (`@AniPulseTvRu`, `300` подписчиков)**:
   - Автозалив YouTube API на паузе (`YOUTUBE_UPLOAD_PAUSED=1`, `YT_AUTO_COMMENT=0`), VK и TikTok работают автоматически.
   - [`shorts/moment.py`](../../AnimuPuls_TG/shorts/moment.py) переведён на формат `45–58 с`, полный экран `9:16` (`1080×1920`), крупные субтитры без концовки; пачка из 3 роликов собрана в `AnimuPuls_TG/manual_shorts/`, `short_01.mp4` загружен вручную 20.12.2026.

---

## 3. Приоритетный план следующих шагов (точка продолжения)

0. **Глобальный QA-конвейер экосистемы (Волны 1–3 реализованы и пройдены `21.12.2026`, спецификация [`docs/GLOBAL_QA_SPEC.md`](GLOBAL_QA_SPEC.md))**:
   - [x] **Волна 1:** изолированная локальная песочница шлюза (`scripts/qa-sandbox-gateway.mjs`, `os.tmpdir()`, RAM-кэш постеров + SSE Watch Party) и живая read-only канарейка (`scripts/qa-canary.mjs`, **24/24 PASS** по RU, NL `:8443`, реальным HLS-потокам и HMAC-подписи `200`/`403`).
   - [x] **Волна 2:** Web Playwright на 5 экранах (`360×800`, `390×844` WebKit/Safari, `768×1024`, `1280×860`, `1920×1080`) × 3 темы + 7 наборов E2E (**62/62 PASS**); по итогам первого прогона исправлен реальный баг горизонтального переполнения планшета `768px` на `/my` (`+51px`) и добавлен `aria-label` для иконок планшетного rail в `NavBar.tsx`.
   - [x] **Волна 3:** глубокий Android BlueStacks автопрогон (`scripts/android_qa_runner.py` — смартфон `720×1520` + планшет `1920×1080`, `DonateSheet`, фильтры каталога, `AuthDialog` с `Показать/Скрыть`, все 4 вкладки `PlusHub`, `Скачать серии`, живой плеер + `WatchParty` + `Настройки плеера`, **14/14 PASS, 0 крашей/ANR в `logcat`**; на планшете `1920×1080` кнопки `Яндекс/VK` в `AuthDialog` доступны внутренним скроллом карточки) и единая кнопка `scripts/global-qa.ps1` со сводным HTML-отчётом `qa-report/index.html`.
   - [x] **Волна 4 (пройдена `25.12.2026`):** прогон подписанного `AniPulse-1.2.8-direct-release.apk` поверх `1.2.6` на физическом `MiTV-AYFR0` (Android 14, `armeabi-v7a`, `PASS 4/4`, живое видео `86,8 МБ PSS`, `0` крашей/EGL/OOM/Lookahead). *(Опционально позже: `Robolectric/Roborazzi` и таймер канарейки на VPS.)*
0.5. **Унификация поддержки: единый срочный «Хранитель» (спецификация [`docs/UNIFIED_KEEPER_SPEC.md`](UNIFIED_KEEPER_SPEC.md), завершено `21.12.2026`):**
   - [x] **Волна 1:** API-шлюз (`donate.js`, `gateway.js`, `watch-party.js`, `wave3.js`, тесты `donate`/`plus-and-tg`/`wave3`, песочница/канарейка) — единый статус `Хранитель`, отказ от `patronPermanent`, полное снятие при `nowMs >= until` (`117/117 PASS`).
   - [x] **Волна 2:** Web (`anipulse-web`) — единая витрина `/support`, «Кабинет Хранителя» на `/plus` (без `404`), единый бейдж `Хранитель`, доска на Главной, `pnpm run check` + `pnpm run build` + Playwright `62/62`.
   - [x] **Волна 3:** Android / Android TV (`anime-app`) — `DonateSupport.kt`, `PlusHubScreen.kt`, `ProfileScreen.kt`, `HomeScreen.kt`, `PlayerScreen.kt`, `DirectDebug` + `RustoreDebug` JUnit, BlueStacks QA `14/14 PASS` (смартфон + планшет, `0` крашей/ANR).
   - [x] **Волна 4:** Telegram-бот (`AnimuPuls_TG`: тег `Хранитель` с автоснятием, `/card`, напоминания за 3 дня, воскресная благодарность «Хранителям AniPulse», `463` pytest / `53` TG UX / `37` VK) + `scripts\check-keeper-brand.ps1 -Strict` (`0` остаточных вхождений) в `preflight.ps1`.

1. **Контроль охватов обновлённого VK через 3–4 дня (~24–25.12.2026, опционально Волна 4)**:
   - Проверить статистику новых автоматических карточек и клипов с кодами в `vk.ru/anipulsetv_ru`: если у `video.save` всё ещё будет `views == local_views` (`3–5` просмотров), провести тест ручных клипов (3 ролика из `build_manual_shorts_pack.py`) / перевести автозалив на `shortVideo.create` и подготовить анонс паблика в `@anipulsetv`.
2. **Подключение СБП через ЮKassa (самозанятый)**:
   - Заявка отправлена; после одобрения и получения ключей добавить провайдер `sbp` в `server/donate.js` (рядом с ЮMoney) и кнопку «Оплатить по СБП» на сайте (`/support?tab=plus`) и в `DonateSupport.kt`.
3. **VK ID OAuth — завершение настройки**:
   - Дождаться ответа от `devsupport@corp.vk.com` на письмо с `marc.1010@yandex.ru` по доставке СМС/звонка-сброса на YOTA (`*6860`), сохранить домен `anipulsetv.ru` и `redirect_uri` в кабинете VK ID и проверить живой вход через `id.vk.ru`.
4. **Дозаливка `1.2.8 (44)` в сторы и плановый мониторинг**:
   - **Яндекс ТВ:** пройти 2FA в `dialogs.yandex.ru` для аккаунта `Ani Pulse` и загрузить `AniPulse-1.2.8-rustore-release.apk` (текст `1.2.8` готов, без стоп-слов п. 6.4).
   - **RuStore:** дождаться завершения модерации `1.2.7 (43)` (`versionId=2065054031`), затем загрузить `AniPulse-1.2.8-rustore-release.apk` через `scripts/rustore_publish.py`.
   - **Через 2–3 недели после выхода `1.2.8`:** снять `bug-report-store.js --days 30` (проверить уход крашей Яндекс ТВ, `Lookahead` и 32-bit OOM на живой аудитории).
   - **Стратегический бэклог:** миграция `sync.json` (`~8.65 МБ`) → `node:sqlite` при приближении к `15 МБ / 1 200` пользователей, обновление `sqlcipher-android 4.15+`, доменная почта Timeweb `noreply@anipulsetv.ru`, чистка 6 старых APK в `output/`.
5. **YouTube Shorts & RuStore ASO**:
   - Проверить аналитику ручного `short_01.mp4` в YouTube Studio, выложить `short_02.mp4` и `short_03.mp4`.
   - После выхода `1.2.6` / `1.2.7` из модерации в RuStore применить ASO-текст из [`docs/RUSTORE_ASO.md`](RUSTORE_ASO.md) и обновить скриншоты.
6. **Индексация и расширение `1080p`**:
   - Проверить индексацию `/plus`, `/llms-full.txt`, `/app`, `/android-tv` и карточек `/anime/{id}` в Яндекс Вебмастере и Google Search Console.

---

## 4. Архив выполненных этапов и релизов

- [x] **Релиз `1.2.8` (`versionCode = 44`, 25.12.2026)**: фиксы стабильности Яндекс ТВ (`Anime4K` EGL pre-flight + откат), `composeBom 2025.06.01` + дедуп ключей меню плеера, защита от 32-bit OOM (`PlayerBufferPolicy`, потоковая запись загрузок, `RGB_565`), 2-колоночный QR-вход на ТВ, неразрушающий `401`, повтор озвучек для донхуа, App Link `?room=`, контраст тёмной темы `crimson` (`#14060B`). Проверен на физическом `MiTV-AYFR0` (`PASS 4/4`, `86,8 МБ PSS`, `0` крашей), опубликован на OTA (`anipulsetv.ru` + NL), вебе (`anipulse-web@3dc69ab`), Telegram (`#470`, `message_id=729`) и 4PDA (`showtopic=1130694`, `id=36853229`).
- [x] **12-блочный аудит, рефакторинг и локальный CI/CD (Волны A + B + C + P2, 25.12.2026)**: распил монолитов (`gateway.js` → 20 модулей, `shorts/moment.py` & `trailer.py` → 9 модулей с фасадами), `anipulse-backup-sync.service` под `CAP_DAC_READ_SEARCH`, `anipulse-web.Dockerfile` с единым `npm_config_node_linker=hoisted` (`8m58s → 6m22s`), `useDialogA11y` + `assertRoomCode` + `roomRef` + выравнивание 152-ФЗ, снятие HSTS на NL `:8443`, перевод приватных GH Actions на `workflow_dispatch:` (`scripts/deploy_moscow.ps1`), безопасная ротация Gemini key (`scripts/set_gemini_key.py --sync-nl`, ротация выполнена), права `takertap-license.service` (`0644`/`0600`). Финал: `security-check -Strict -RemoteStat 0/0`, `drift 34/35`, `qa-canary 24/24`, `check:site 0` ошибок, Playwright `65/65`, `AnimuPuls_TG 507 passed`, `anime-app 151/151` (`CI` + `Security Scan` = `success`).
- [x] **Релиз `1.2.7` (`versionCode = 43`, 22.12.2026)**: единый срочный статус «Хранитель» с подробным описанием преимуществ, компактный профиль со складными разделами, объявления и фоновые уведомления с VPS без Google/Firebase, TV QR-вход и фиксы D-pad/регистрации, «Смотреть вместе», семейные профили, история просмотра, пакетная загрузка сезона до 12 серий, аудит SEO/GEO/CWV/безопасности (`CLS 0` на `/catalog` и `/support`, `/schedule` мобильный TBT `147–250 мс`, `/og/poster/[id]` JPEG с лимитами, HSTS и усиление `gateway.js`/`hls-relay.js`, `check-keeper-brand.ps1` = `0`).
- [x] **Четырёхволновой аудит и харденинг безопасности экосистемы (`20.12.2026`)**: Волна 1 (шлюз, `withUsersLock`, `__Host-oauth_bind`, `scrypt`-семафор, `AES-256-GCM` бэкапы + off-site на NL), Волна 2 (веб CSP/внешние скрипты, `0` CVE, Actions pinned by SHA, Semgrep), Волна 3 (`AnimuPuls_TG` `-tls_verify 1`, `BytesIO` RSS, systemd `UMask=0077`), Волна 4 (Android `filterTouchesWhenObscured`, очистка при `logout()`, `guava:33.7.2-android`, вкладка «История»). Гейт `security-check.ps1 -Strict -RemoteStat` — `0` ошибок.
- [x] **Релиз `1.2.6` (`versionCode = 42`, 20.12.2026)**: NL-прокси failover для Shikimori (`41,2 с → 1,6 с` SSR), часовые пояса в расписании, единая лента «Обновления», `Anime4KEglConfigChooser` (фикс краша на Яндекс ТВ), фикс двойной паузы на пульте, атомарный CSS/SW v8 для iOS 18 Safari, динамический `/llms-full.txt`.

- [x] **Релиз `1.2.5` (`versionCode = 41`, 15.12.2026)**: 4-волновой аудит стабильности, безопасности и производительности; фикс краша выхода из Anime4K OpenGL и сброса `edge-to-edge`; перенос SQLCipher/офлайн-IO с main thread (`dagger.Lazy`); спойлеры и удаление комментариев, `genre_v2` в каталоге, синтаксис серий `1..24`, TV `Dialog` меню плеера; `byteLru` 128 МБ на шлюзе, закрытие утечки сокетов `hls-relay`, строгий `POST /alapi/auth/logout`; свод форума `@anipulsetv` к 5 закреплённым топикам, фикс ложных срабатываний антимата/антиспама.
- [x] **Релиз `1.2.4` (`versionCode = 40`, 15.12.2026)**: HTTP-прокси `CONNECT` failover в `GatewayFailoverInterceptor.kt` (проверено вживую под прокси), TV фокус `↓` с плашек пропуска сразу на таймлайн, системные отступы Android 15+, возврат комментариев одиночных тайтлов; полная стабилизация мобильной вёрстки сайта (`375×540` / iPhone SE / `createPortal` для модалок и меню «В список»).
- [x] **Релиз `1.2.3` (`versionCode = 39`, 14.12.2026)**: реформа Telegram-форума (2–3 поста/день + нативные `send_poll`), 4-секундный VPN-фейловер, перемотка стрелками на выделенном таймлайне Google TV (`10 с → 30 с → 60 с`), клик по карточке Хранителя -> публичный профиль, прогресс-бар сбора на серверы и ранг «Старший Хранитель».
- [x] **Релиз `1.2.2` (`versionCode = 38`, 13–14.12.2026)**: NL HTTPS-зеркало `:8443` + HMAC-подписанный HLS-ретранслятор Kodik + Cloudflare US rewrite для AniLiberty; `GatewayFailoverInterceptor.kt` и same-origin `/alapi/` на вебе; закрытие 32 крашей и 3 TV-правок; браузерная POST-форма ЮMoney, HMAC-SHA256 `sign`, Telegram-алерты о донатах, `MemoryMax=512M` и `bug-report-store.js`.
- [x] **Релиз `1.2.1` (`versionCode = 37`, 13.12.2026)**: «Хранители AniPulse» (4 векторные анимированные рамки, 17-й медальон `patron`, QR на ТВ), серверный каталог-индекс `anilibria-match.js` для `1080p`, автопропуск эндинга, офлайн-загрузки серий на Android и Android TV; выход `1.2.1` в RuStore и Яндекс ТВ.
- [x] **Релиз `1.2.0` (`versionCode = 36`, 12.2026)**: редизайн Obsidian Cinema, 12 аниме-аватаров, точное число серий по озвучкам в `/alapi/kodik-dubs`, бейдж «Новая серия», клиентский шейдер `Anime4K` (WebGL2 + OpenGL ES 2.0), подписки `/sub` и запуск конвейера Shorts.
