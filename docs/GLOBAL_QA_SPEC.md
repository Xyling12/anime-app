# Спецификация глобального QA-конвейера AniPulse

Быстрый старт и границы проверок — [план стабилизации](STABILIZATION.md). Перед E2E Playwright проверяет порт локального шлюза через `/__qa/health`. При штатном запуске занятую площадку не переиспользуем. Для отдельно поднятой песочницы можно задать `QA_NO_WEBSERVER=1` и её локальный `QA_BASE_URL`. При пропуске всех слоёв global-qa завершится кодом 2 без перезаписи отчёта. Веб-слой требует свежий JSON с выполненными тестами.

Единый стандарт комплексного тестирования экосистемы **AniPulse** (Сайт `anipulse-web`, Android смартфон/планшет/TV `anime-app`, API-шлюз `/alapi/*`, NL-зеркало `:8443` и боты `AnimuPuls_TG`).

Цель: автоматически ловить дефекты вёрстки, поломанный плеер, сломанную авторизацию, регрессии `AniPulse Plus`, краши APK и отвалы внешних провайдеров **до коммита, деплоя и публикации сборок**, без загрязнения боевых данных.

---

## 1. Архитектура четырёхслойного конвейера

```mermaid
flowchart LR
  S1["Слой 1: Preflight & Unit\n(Gateway 116, TG/VK strict,\nWeb lint/tsc, Android JUnit)"] --> S2["Слой 2: Web Playwright E2E\n(5 вьюпортов × 3 темы +\nинварианты вёрстки)"]
  S2 --> S3["Слой 3: Android ADB Runner\n(BlueStacks Phone + Tablet,\nопц. TV D-pad + logcat)"]
  S3 --> S4["Слой 4: Live Canary\n(Живые потоки, расписание МСК,\nRU + NL зеркало :8443)"]
  S4 --> R["Единый отчёт\nqa-report/index.html"]
```

### Принцип двух контуров (ноль мусора на проде)
1. **Локальная изолированная песочница (`qa-sandbox-gateway.mjs`)**:
   - Запускает реальный `anime-app/server/gateway.js` на локальном порту (`127.0.0.1:8099`) с переменными:
     - `ANIPULSE_DATA_DIR=<os.tmpdir()>/anipulse-qa-sandbox-<runId>` (строго вне Git-дерева!)
     - `ANIPULSE_DEV_CORS=1`
     - `ANIPULSE_SYNC_WRITE_DELAY_MS=0`
     - `ANIPULSE_PUBLIC_URL=http://127.0.0.1:3005`
   - Автоматически создаёт детерминированных тестовых пользователей с 3 ролями:
     - `guest` — неавторизованный гость;
     - `qa_regular` — обычный авторизованный пользователь (для проверки ограничений, 15-сек тест-драйва тем, приглашения в Plus);
     - `qa_plus` — активный подписчик `AniPulse Plus` + статус «Хранитель», 2 семейных профиля, сохранённые моменты, история просмотра, кастомная подборка.
   - Дополнительно обеспечивает стабильный локальный прогон на Windows:
     - RAM-кэш постеров и read-only прокси `/_next/image?url=...` (обходит FakeIP `198.18.0.x` от TUN VPN без ослабления боевого `next.config.ts`) с пулом на 6 параллельных запросов;
     - SSE-стриминг (`text/event-stream` через `proxyRes.pipe(res)`) для комнат Watch Party;
     - служебные QA-эндпоинты `/__qa/session?role=` (быстрое переключение cookie-ролей) и `/__qa/next-client` (ротация тестового `X-Forwarded-For` для сброса rate-limit `auth/login` между независимыми тестами).
   - Принимает на себя все мутирующие E2E-сценарии (регистрация, вход/выход, TV QR-код, смена палитр/рамок/баннера, создание/удаление моментов и комментов, Watch Party, удаление истории, баг-репорты) и бесследно удаляет временную папку после прогона. Во всех Playwright-сценариях `mc.yandex.ru` блокируется, чтобы не загрязнять боевую Метрику.
2. **Живая read-only канарейка (`qa-canary.mjs`)**:
   - Ходит только в режиме чтения по боевым `https://anipulsetv.ru` и `https://anipulsetv.duckdns.org:8443`.
   - Запуск `node scripts/qa-canary.mjs --read-only` проверяет доступность страниц и зеркала, версии, расписание, каталог, постеры, контрольные плейлисты и конфигурацию поддержки. ТВ-код и подтверждение входа проверяются только в локальной песочнице. Успех проверки плейлиста не подтверждает показ первого кадра.

---

## 2. Полная матрица проверяемых функций

### 2.1. Плеер (Web `Player.tsx` + Android `PlayerScreen.kt`)
- Загрузка озвучек и переключение источников: AniLibria (`1080p`) ↔ Kodik (`720p/480p/360p`), многосезонный offset дунхуа («Пожиратель звёзд 3–4», `56523`/`56524`).
- Переключение озвучки без потери позиции, смена серии вперёд/назад.
- Старт HLS-потока (`hls.js` / `ExoPlayer`), смена качества, смена скорости (`0.5x–2x`), перемотка, фулскрин.
- Одиночный клик паузы (отсутствие двойного переключения play/pause).
- Автопропуск рекапа, опенинга и эндинга + автопереключение следующей серии.
- **Anime4K** (`Anime4KCanvas` / `Anime4KSurfaceView`): переключение без ошибок WebGL/EGL и без чёрного экрана.
- Цветовые пресеты: Web (`none`, `night`, `vivid`, `cinema`) и Android (`none`, `night`, `dim`, `cinema`).
- Горячие клавиши и модалка `?` (`ShortcutsModal`), геометрия тулбара при открытых комментариях (`.watch-player.has-comments`).
- **Смотреть вместе (`WatchParty`)**: создание комнаты, подключение по коду, синк паузы/позиции, выход.
- **Сохранённые моменты**: добавление таймкода в плеере -> отображение в профиле -> клик по моменту открывает нужную серию ровно на `timeSec`.
- Напоминания финала (`DonateFinaleNotice`, `DonateMilestoneModal`).
- Android-специфика: диалог офлайн-скачивания (`EpisodeDownloadsDialog`), поворот экрана, отсутствие утечек звука и крашей на `back`.

### 2.2. Авторизация, сессии и профиль
- Регистрация (валидация полей, дубль email), вход, сохранение сессии после F5 (`refresh`/`me`), выход (`logout` очищает cookie/токен и приватный UI), восстановление пароля (`forgot`/`reset`), баннер подтверждения email (`EmailVerification`).
- OAuth-редиректы (Яндекс ID + готовность VK ID `/auth/callback`).
- **TV QR-вход (полный сквозной цикл)**: `/alapi/auth/tv-code` -> открытие `/tv?code=XXXXXX` гостем (просит вход) и авторизованным пользователем -> `/alapi/auth/tv-approve` -> `/alapi/auth/tv-poll` возвращает валидную сессию.
- Редактирование профиля: смена ника, 12 встроенных аватаров, загрузка собственного аватара (`avatar-upload`), привязка Telegram (`tg-link`), защитный барьер удаления аккаунта.
- Гость при защищённом действии (коммент, оценка, момент, сохранение настроек Plus) получает `AuthDialog`, а не `500` или зависший спиннер.

### 2.3. AniPulse Plus (`PULSE+`) и Поддержка
- **Студия оформления (`/plus?tab=style#supporter-frames` и `PlusHubScreen`)**:
  - 6 цветовых палитр + `OLED Black`; 15-секундный тест-драйв для обычного юзера с автооткатом.
  - 7 пресетов баннера + загрузка кастомного баннера `960×320` (`POST /alapi/banner-upload`).
  - 6 анимированных рамок аватара (`AnimeAvatarFrame`), проверка их рендера в профиле, комментариях и топе.
  - Флаг `hideName` («Скрыть имя в списке поддержавших»).
- **Семейные профили**: создание, переключение, жёсткая изоляция слотов (история, сохранённые моменты и импорт Shikimori одного профиля не видны в другом).
- **Умный просмотр и статистика**: приоритет озвучек, тепловая карта, радар студий/озвучек, активность по дням недели, 17 достижений (включая `patron`), публичный профиль `/u/[nick]` и `UserCardSheet`.
- **Коллекции и перенос данных**: кастомные подборки (создать, добавить тайтл, публичность `/alapi/lists/public`), импорт из Shikimori, **экспорт коллекции в JSON и CSV (UTF-8 BOM)**.
- **Донаты и Plus (`/support` и `DonateSupport.kt`)**: цель месяца (`/alapi/donate/config`, `Cache-Control: no-store`), переключение сумм и тарифов Plus (`100 / 270 / 990 ₽`), ответ `/alapi/donate/pay` (HTML POST-форма ЮMoney без `403`/`500`), проверка `rustore`-флейвора (`ENABLE_OTA=false`).

### 2.4. Каталог, «Моё», История, Расписание, Карточка, Зеркало и крайние случаи
- **«Моё» и История (`/my`, `LibraryScreen`, `/alapi/sync`)**: смена статусов (`Смотрю`, `В планах`, `Просмотрено`, `Брошено`), оценки `1–10`, группировка истории (`Сегодня`, `Вчера`, `На этой неделе`, `Ранее`), **удаление одной серии и очистка истории** (`deleted: true` tombstone переживает перезагрузку и повторный синк!), блок «Продолжить просмотр» на Главной.
- **Поиск (`SearchAutocomplete`)**: кириллица и латиница («Фрирен», «Пожиратель звёзд», «Стальной алхимик»), пустой запрос, дебаунс без дублей; комплаенс-скрытие `22319`.
- **Каталог (`/catalog`, `CatalogScreen`)**: жанры (`SelectMenu`, ноль нативных `<select>`), год, тип, статус, сортировка, пагинация, сброс фильтров, SEO-разделы (`/ongoing`, `/relizy`, `/podborki`, `/catalog/zhanr/[slug]`).
- **Эфир / Расписание (`/schedule`, `ScheduleScreen`)**: вкладки дней недели, время в `Europe/Moscow` (МСК), кликабельность тайтлов.
- **Карточка тайтла (`/anime/[id]`, `TitleScreen`)**: постер + fallback `/alapi/poster/:id`, `AgeRatingBadge`, франшиза (связанные сезоны/фильмы), комментарии (загрузка, отправка, спойлер, удаление своего, жалоба), `OpenInAppLink`.
- **Рейтинг (`/leaderboard`), «Для вас» (`ForYouRow`), баг-репорт (`BugReportDialog`)**.
- **VPN-зеркало и failover**: отсутствие захардкоженных `https://anipulsetv.ru/alapi/` в браузерных запросах; подписанный NL `/hls/` отдаёт `200`, поддельная подпись — `403`.
- **Крайние случаи**: `404` и `/anime/99999999`, пустой аккаунт новичка, длинные заголовки, отсутствие зависания `BrandSplash` и устаревшего SW-кэша, все юридические и информационные страницы (`/privacy`, `/terms`, `/for-right-holders`, `/rightholders`, `/community-rules`, `/recommendations-rules`, `/personal-data-consent`, `/about`, `/app`, `/android-tv`, `/changelog`).

---

## 3. Матрица экранов и автоматические инварианты вёрстки

### Web (Playwright — 5 профилей устройств × 3 темы)

| Профиль | Разрешение | Движок | Что ловит |
|---|---|---|---|
| `mobile-small` | `360×800` (touch) | Chromium | Сжатие кнопок, переполнение чипов, длинные названия |
| `mobile-ios` | `390×844` (touch) | **WebKit (Safari)** | Баги iOS flexbox, `backdrop-filter`, `safe-area`, модалки |
| `tablet` | `768×1024` (touch) | Chromium | Граничные брейкпоинты сетки и шапки |
| `laptop` | `1280×860` | Chromium | Клиппинг сайдбара снизу и тулбара плеера с комментариями |
| `desktop-fhd` | `1920×1080` | Chromium | Растянутые сетки, центрирование, модалки |

**Жёсткие инварианты на каждой проверенной странице:**
1. `document.documentElement.scrollWidth <= window.innerWidth + 1` (ноль горизонтального скролла).
2. Ноль `pageerror`, ноль `console.error`, ноль React hydration warnings.
3. Ноль неожиданных ответов `>= 400` от `/alapi/*` и статики.
4. У каждого видимого `<img>` `complete === true && naturalWidth > 0`.
5. Ключевые контролы навигации (`.cinema-sidebar`, `.cinema-mobile-nav`, 5 канонических вкладок) и тулбара плеера полностью помещаются в видимой области и не перекрывают друг друга.
6. Ноль нативных `<select>` на страницах каталога и настроек; ноль захардкоженных обращений к `anipulsetv.ru/alapi/` на локальном/зеркальном origin; `ym-hide-content` присутствует на приватных секциях.

### Android (BlueStacks + отложенный TV-проход)
- **Смартфон**: `720×1520 @ 240dpi` (`BottomNavigationBar`).
- **Планшет**: `1920×1080 @ 240dpi` (`NavigationRail`, ровно одна монограмма `AP`).
- **Android TV (после получения доступа к Mi TV Stick)**: `1920×1080 @ 320dpi` (`960×540dp`, `leanback=true`, только `KEYCODE_DPAD_*`, **никогда** `wm size`/`wm density`/`adb uninstall`).
- **Автоинварианты Android:** ноль `AndroidRuntime:E` / `FATAL EXCEPTION` / `ANR` в `logcat` (включая отсутствие `Placement happened before lookahead` и EGL-крашей), ключевые элементы в XML-дереве `uiautomator dump` находятся внутри границ экрана, автосброс `wm size reset` / `wm density reset` и шкал анимаций (`animator_duration_scale` и др.) в `finally`. На время прогона BlueStacks временно ставит `animator_duration_scale 0` (чтобы бесконечная анимация `AnimeAvatarFrame` не вешала `uiautomator dump`), а в `PlayerScreen` будит OSD и ставит ExoPlayer на паузу для стабильного чтения дерева `Смотреть вместе` и `Настройки плеера`.

---

## 4. Охранные правила конвейера QA

1. **Пакетный менеджер `anipulse-web` — только `pnpm`**: устанавливать `@playwright/test` строго через `pnpm add -D @playwright/test`, никогда не создавать `package-lock.json` (ломает `pnpm install --frozen-lockfile` в `ci.yml` и `docker-publish.yml`).
2. **Чистота Docker-образа и Git**: `playwright-report/`, `test-results/`, `qa-report/`, `.qa-sandbox/` исключены в `.gitignore`, `.dockerignore` и `eslint.config.mjs`; `e2e/` и `playwright.config.ts` исключены в `.dockerignore` и `paths-ignore` у `docker-publish.yml`.
3. **Хуки секретов (`.githooks/pre-commit` + Gitleaks)**: любые тестовые пароли длиной `>= 12` символов либо генерируются динамически в рантайме, либо помечаются `// gitleaks:allow`; временные `users.json` создаются строго в `os.tmpdir()`.
4. **Память Windows**: Playwright, `next build`, Gradle и BlueStacks запускаются **строго последовательно**; после Gradle обязательно вызывается `.\gradlew.bat --stop`; перед запуском BlueStacks проверяется `>= 4500 МБ` свободной виртуальной памяти.
5. **Защищённые файлы Android**: `app/build.gradle.kts` не изменяется без явного разрешения владельца.

---

## 5. План реализации по волнам и фактический статус (21.12.2026)

| Волна | Статус | Состав работ | Ключевые файлы | Фактический результат |
|---|---|---|---|---|
| **Волна 1** | **DONE** | Изолированная песочница шлюза + живая канарейка видео/зеркала | `anime-app/scripts/qa-sandbox-gateway.mjs`, `anime-app/scripts/qa-canary.mjs` | Песочница поднимает `gateway.js` в `os.tmpdir()` с 3 ролями, SSE Watch Party и RAM-кэшем `/_next/image`; канарейка **24/24 PASS, 0 WARN, 0 FAIL** (включая `52991`, `56524` `ep1/ep169`, `5114`, `32281`, комплаенс `22319`, RU + NL `:8443` `200`/`403`) |
| **Волна 2** | **DONE** | Глобальный Playwright-контур на 5 экранах × 3 темы + фиксы прода | `anipulse-web/playwright.config.ts`, `anipulse-web/scripts/qa-web-launcher.mjs`, `anipulse-web/e2e/01..07*.spec.ts` | **62/62 PASS** на 5 экранах (Chromium + WebKit/Safari) × 3 темы. Найдены и выложены в прод (`anipulse-web@5ad2591`) 2 реальных фикса: убрано переполнение `/my` `+51px` на планшете `768×1024` (`MyClient.tsx`) и добавлен `aria-label` для иконочного rail в `NavBar.tsx`. `ci.yml` намеренно оставлен быстрым (`lint + tsc + build`), так как кросс-репозиторный Playwright зависит от соседнего `anime-app/server/gateway.js` и запускается локально через `pnpm run test:e2e` / `global-qa.ps1` |
| **Волна 3** | **DONE** | Глубокий автопрогон APK на BlueStacks (телефон + планшет) + единая кнопка `global-qa.ps1` | `anime-app/scripts/android_qa_runner.py`, `anime-app/scripts/global-qa.ps1` | **14/14 PASS, 0 WARN, 0 FAIL** (`anime-app@b38bffe`): Phone `720×1520` и Tablet `1920×1080` — `DonateSheet`, фильтры Каталога, Эфир, Моё + История, `AuthDialog` (`Показать`/`Скрыть`), все 4 вкладки `PlusHub`, `Скачать серии`, реальное видео в `PlayerScreen` (`WatchParty` + `Настройки плеера`), `0` крашей/ANR в `logcat`; единый отчёт `qa-report/index.html` |
| **Волна 4** *(отложена)* | **PENDING** | **4А (при доступе к Mi TV Stick):** TV D-pad автопроход (`--mode tv --serial <IP:PORT>`). **4Б (по разрешению правки `build.gradle.kts`):** `Robolectric + Roborazzi` офлайн-скриншоты Compose (Phone/Tablet/TV `960×540dp` + `fontScale 1.3`). **4В (опц.):** `systemd.timer` канарейки на VPS с алертами в ТГ. | `android_qa_runner.py --mode tv --serial`, `global-qa.ps1 -TvSerial`, опц. `app/src/test/.../*ScreenshotTest.kt`, `server/deploy/anipulse-canary.timer` | Готово к запуску дома на физическом Android TV; `app/build.gradle.kts` не изменялся |
