# Техническая спецификация и план работ AniPulse `v1.2.8` (`versionCode = 44`)

Документ фиксирует точку старта и волновой план работ по результатам реального пользовательского фидбека (RuStore, 4PDA, серверные баг-репорты за 30 дней и голосование на сайте) на **24 декабря 2026**.

---

## 1. Базовая точка старта (проверено 24.12.2026)

- **Репозитории и конвейер**:
  - `anime-app@main`, `anipulse-web@master`, `AnimuPuls_TG@main` — чистые рабочие деревья, активны `.githooks/pre-commit`, `preflight.ps1 -RunSecurity` = `0` ошибок / `0` предупреждений, `check-keeper-brand` = `0` совпадений.
  - Живая канарейка `scripts/qa-canary.mjs`: **`24/24 PASS`** (`anipulsetv.ru` и NL `:8443` оба на `1.2.7 / 43`).
  - Отзывы RuStore: отвечены **`11/11`** (включая 5 свежих ответов 24.12 через `scripts/rustore_publish.py`).
  - В `scripts/rustore_publish.py` добавлена автоматическая блокировка стоп-слов по п. 6.4 RuStore (`VPN`, `прокси`, `резервное зеркало`, `Telegram`, `YouTube` и др.) и поддержка `--list-reviews` / `--reply-comment-id`.
- **Защищённые файлы Android (НЕ ТРОГАЕМ в Волнах 1–3)**:
  - `SettingsStore.kt`, `AppDatabase.kt`, `DatabaseKey.kt`, `AppIntegrity.kt`, `AnimeLibApp.kt`, `MainActivity.kt`, `network_security_config.xml`, `AndroidManifest.xml`, `proguard-rules.pro`.
  - `app/build.gradle.kts` (`versionCode = 44`, `versionName = "1.2.8"`) — **только в Волне 4 и строго после отдельного подтверждения владельца**.
  - Несекретные пользовательские настройки (`downloadQuality`) хранятся в `PlayerUiPrefs.kt`, не затрагивая зашифрованный `SettingsStore.kt`.

---

## 2. Волна 1 — Память плеера (OOM-фикс) и выбор качества загрузок / `360p`

### 1.1. Адаптивный буфер ExoPlayer против `OutOfMemoryError` (Android / Android TV)
- **Проблема из `bug-reports.jsonl`**: 3 краша `OutOfMemoryError` в потоке `ExoPlayer:Playback` (`MiBox4` с лимитом heap `160 МБ`, `43FCY3` 32-bit Android 11, `25078RA3EL` с лимитом `256 МБ`). Причина: в `ui/player/PlayerScreen.kt` (`DefaultLoadControl.Builder()`) стоит `maxBufferMs = 120_000` (2 минуты 1080p-видео) без `setTargetBufferBytes`.
- **Решение**:
  - Вынести чистую функцию расчёта параметров буфера (например, `PlayerBufferPolicy.kt` в `ui/player/`):
    - `lowRam` (`ActivityManager.isLowRamDevice` или `memoryClass <= 192` МБ — 32-битные ТВ-приставки и бюджетники): `minBufferMs = 15_000`, `maxBufferMs = 30_000`, `targetBufferBytes = 20 * 1024 * 1024`, `prioritizeTimeOverSizeThresholds = false`.
    - `standard` (`memoryClass` `193..384` МБ): `minBufferMs = 20_000`, `maxBufferMs = 45_000`, `targetBufferBytes = 32 * 1024 * 1024`, `prioritizeTimeOverSizeThresholds = false`.
    - `highMem` (`> 384` МБ): `minBufferMs = 25_000`, `maxBufferMs = 60_000`, `targetBufferBytes = 48 * 1024 * 1024`, `prioritizeTimeOverSizeThresholds = false`.
    - Сохранить `bufferForPlaybackMs = 2_000`, `bufferForPlaybackAfterRebufferMs = 4_000`.
  - Покрыть JUnit-тестом `PlayerBufferPolicyTest.kt` (все 3 профиля + инварианты `bufferForPlayback <= bufferForPlaybackAfterRebuffer <= minBuffer <= maxBuffer`, `targetBufferBytes > 0`).

### 1.2. Выбор качества прямо в «Скачать серии» + паритет `360p` в профиле (Android + Web)
- **Проблема из отзыва RuStore (Кирилл, 23.12)**: пользователь хочет качать серии на телефон в качестве ниже `720p`, но в диалоге `EpisodeDownloadsDialog.kt` нет выбора качества и не видно текущее качество, а в настройках профиля на Android и Web нет `360p`.
- **Решение**:
  - **Android (`PlayerUiPrefs.kt`)**: добавить `getDownloadQuality(context): Int` / `setDownloadQuality(context, q: Int)` со значениями `0` («Как в плеере»), `360`, `480`, `720`, `1080` (по умолчанию `0` — полная обратная совместимость).
  - **Android (`TitleViewModel.kt` + `EpisodeDownloadsDialog.kt` + `TitleScreen.kt`)**:
    - В `TitleState` добавить `downloadQuality: Int` и метод `setDownloadQuality(q: Int)` в `TitleViewModel`.
    - В `startDownload()` выбирать `val targetQ = if (downloadQ > 0) downloadQ else settings.preferredQuality` и подбирать поток `video.pickQuality(targetQ)` (если точного `360p` нет — безопасный ближайший доступный).
    - В шапку `EpisodeDownloadsDialog.kt` добавить компактную прокручиваемую строку чипов «Качество загрузки: Как в плеере / 360p / 480p / 720p / 1080p» с `tvFocusHighlight` для D-pad и подсказкой для `360p/480p` («меньше трафика и места»).
  - **Паритет `360p` в настройках профиля (Android + Web)**:
    - `anime-app`: `ProfileViewModel.kt` (`listOf(0, 360, 480, 720, 1080)`) + `ProfileScreen.kt` (добавить чип `360p`).
    - `anipulse-web`: `src/app/profile/ProfileClient.tsx` (`[0, 360, 480, 720, 1080]` + чип `360p` в блоке «Качество по умолчанию»).
  - Покрыть JUnit-тестами выбор качества загрузки (`360/480/720/1080/fallback`).

### 1.3. Нормализация оценки Shikimori (`8.720000000` -> `8.72`) на шлюзе, Android и Web
- **Проблема (скриншот 24.12, «Ван-Пис»)**: Shikimori API отдаёт `"score": "8.720000000"` (9 знаков после запятой), из-за чего в Android выводится `★ 8.720000000 Shikimori`, что переносит соседний бейдж оценки AniPulse на вторую строку и ломает верстку карточек.
- **Решение (двойная защита — сразу для старых APK + на клиентах)**:
  - **Шлюз (`server/gateway.js` + unit-тест)**: при проксировании JSON-ответов `/alapi/shikimori/api/...` нормализовать строковые `score` вида `"8.720000000"` до `"8.72"` (через `Number(v).toFixed(2)` или обрезку хвостовых нулей до 2 знаков после запятой, не трогая `null`/`"0.0"`). Это **мгновенно** чинит отображение даже у пользователей на старых APK (`1.2.1` / `1.2.6` / `1.2.7`) без ожидания обновления!
  - **Android (`anime-app`)**: добавить единый хелпер `formatShikimoriScore(raw: String?): String?` (парсинг `toDoubleOrNull()`, форматирование `Locale.US` `%.2f`, например `8.72`) и применить во всех 4 точках вывода (`TitleScreen.kt:357`, `CatalogScreen.kt:222,545`, `HomeScreen.kt:828`, `LibraryScreen.kt` / `PosterCard`) + при сохранении в `Favorite` (`TitleViewModel.kt:347`), чтобы даже старые записи из локальной БД Room не показывали лишние нули.
  - **Web (`anipulse-web`)**: проверить и нормализовать вывод `score` в `anime/[id]/page.tsx`, `TitleClient.tsx`, `seo-text.ts`, `MyClient.tsx`, `wave3.ts` (CSV-экспорт) единым хелпером (`<= 2` знаков после запятой).

---

## 3. Волна 2 — Привязка email и пароля для OAuth-аккаунтов (`@social.anipulse`)

- **Проблема из репорта `Neon` (23.12)**: аккаунты, созданные через Яндекс / VK OAuth, получают технический адрес `<provider>_<id>@social.anipulse` и не могут сами задать email + пароль для входа на старых версиях ТВ или без OAuth.

### 2.1. API-шлюз (`anime-app/server/gateway.js`) + автотесты (`server/tests/`)
Реализовать безопасный двухшаговый поток (с сохранением всех привязок `u.linked`!):
1. **`POST /alapi/auth/bind-email/request`** (авторизация обязательна; CSRF `Origin` check для веб-cookie):
   - Разрешено только если `String(u.email || '').endsWith('@social.anipulse')` (для обычных аккаунтов — `400` «Почта уже привязана к аккаунту»).
   - Валидация email (`EMAIL_RE`, запрет `@social.anipulse`, длина `<= 120`).
   - Проверка уникальности: если email занят другим пользователем — `409` «Почта уже зарегистрирована».
   - Лимиты: по пользователю (`1/мин`, `3/час`, `5/сутки`) и по целевому email (`3/час` против спам-флуда).
   - Внутри `withUsersLock`: сохранить временные поля `u.bindEmailPending = email`, `u.bindEmailCode = 6-digit`, `u.bindEmailExp = now + 15 мин`, `u.bindEmailAttempts = 0` (**НЕ менять `u.email` до подтверждения!**) и отправить письмо с кодом на `email`.
2. **`POST /alapi/auth/bind-email/confirm`** (авторизация обязательна; CSRF `Origin` check):
   - Принимает `{ email, code, password }` (пароль `8–128` символов).
   - Лимит 5 неверных попыток (`bindEmailAttempts >= 5` сбрасывает код -> `429`).
   - Сравнение кода через `sameCode()`, проверка `email === u.bindEmailPending` и `bindEmailExp >= now`.
   - Хэширование пароля через `hashPassword(password)` (с `scrypt`-семафором, вне `withUsersLock`!).
   - Внутри `withUsersLock`: повторно проверить, что `u.email` ещё `@social.anipulse`, email по-прежнему свободен, код валиден; затем установить:
     - `u.email = email`
     - `u.emailVerified = true`
     - `u.pass = newHash`
     - очистить `bindEmailPending` / `bindEmailCode` / `bindEmailExp` / `bindEmailAttempts`
     - **`u.linked` НЕ сбрасывать** (Яндекс / VK продолжают работать!)
     - `u.tv = (u.tv || 0) + 1`, выдать свежий токен и обновить `HttpOnly`-cookie (`{ ok: true, token, email }`).
3. **Тесты (`server/tests/auth.test.js` или `server/tests/bind-email.test.js`)**:
   - Успешный сценарий (`@social.anipulse` -> request -> confirm -> вход по новому паролю + сохранённый `linked.yandex` + старый токен отозван).
   - Отказ на занятой почте (`409`), отказ для не-social аккаунта (`400`), неверный код и блокировка после 5 попыток (`429`), просроченный код, слабый пароль (`< 8`).

### 2.2. Web (`anipulse-web`)
- `src/lib/auth.ts`: `requestBindEmail(email)` и `confirmBindEmail(email, code, password)` (сохраняет новый токен/обновляет `useMe`).
- `src/app/profile/ProfileClient.tsx`: внутри складного блока «Аккаунт» (виден **только** если `me.email?.endsWith("@social.anipulse")`): кнопка «Добавить почту и пароль» → шаг 1 (ввод email, `ym-hide-content ym-disable-keys`) → шаг 2 (код из письма + пароль с показом/скрытием) → обновление профиля и уведомление.

### 2.3. Android / Android TV (`anime-app`)
- `GatewayApi.kt`: `POST auth/bind-email/request` и `POST auth/bind-email/confirm` + DTO.
- `ProfileViewModel.kt`: состояния и методы `requestBindEmail` / `confirmBindEmail` (обновляет сохранённый email и токен в сессии через существующий `ProfileViewModel` / `SettingsStore` API — без правки `SettingsStore.kt`!).
- `ProfileScreen.kt`: пункт «Добавить почту и пароль» в разделе «Аккаунт» (только для `@social.anipulse`) и компактный диалог с прокруткой и `tvFocusHighlight` для D-pad.

---

## 4. Волна 3 — Локальный QA-контур и свежие скриншоты

1. **Gateway**: `node --test "server/tests/*.test.js"` (все старые `119` + новые тесты `bind-email`).
2. **Security & Preflight**: `powershell -ExecutionPolicy Bypass -File scripts\preflight.ps1 -RunSecurity` (`0` ошибок, `check-keeper-brand` = `0`).
3. **Web**: `pnpm run check` (`0` предупреждений), `pnpm run build`, `pnpm run test:e2e` (локальная песочница, 5 экранов, включая проверку `360p` и `bind-email`).
4. **Android (последовательно после `next build`!)**:
   - `.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" testDirectDebugUnitTest`
   - `.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" testRustoreDebugUnitTest`
   - `.\gradlew.bat --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" assembleDirectDebug` + `.\gradlew.bat --stop`
5. **BlueStacks QA (`720×1520` телефон + `1920×1080` планшет)**:
   - `python scripts/android_qa_runner.py --mode bluestacks ...` (`0` крашей/ANR).
   - Снять чистые реальные скриншоты актуального интерфейса (`1.2.8`: Главная, Плеер `1080p/Anime4K`, Эфир с поясами, Скачать серии с чипами качества) для обновления 4PDA и RuStore (закрывает замечание `Fishka TV` про старые скриншоты).

---

## 5. Волна 4 — Деплой и выпуск `v1.2.8` (`versionCode = 44`) + операционные задачи

1. **Деплой шлюза** (`gateway.js`) на московский VPS + `check-deploy-drift.sh` (`0` расхождений AniPulse) + деплой веба (`anipulse-web`).
2. **Релиз APK `1.2.8 (44)`**:
   - Спросить подтверждение владельца на правку 2 строк `versionCode`/`versionName` в `app/build.gradle.kts`.
   - Синхронизировать 4 манифеста и чейнджлоги, собрать `directRelease` + `rustoreRelease` последовательно, выкатить OTA.
   - Перед отправкой в RuStore прогнать `python scripts/rustore_publish.py --validate-only ...` (гарантия прохождения п. 6.4).
   - Показать черновики постов для 4PDA, Telegram `#470`, RuStore и Яндекс ТВ (без автопубликации).
3. **Параллельные операционные триггеры (по готовности внешних площадок)**:
   - Как только `1.2.7` пройдёт модерацию в RuStore и Яндекс ТВ — включить подготовленное объявление + фоновый пуш с VPS (`all`, `14` дней, `keeper_hub`).
   - Как только ЮKassa одобрит договор (`заявка 142758867`) — подключить СБП в `server/donate.js` и `/support` (подтянется в `1.2.7` и `1.2.8` без пересборки APK).

---

## 6. Что сознательно отложено на следующую итерацию (`v1.2.9+`)

- Запросы из `feature-votes.json` (`smart_recs`, расширение `android_widget`, `tv_ambient`) — возьмём в отдельную продуктовую волну после закрытия багов и UX-долгов `1.2.8` и подключения СБП.
