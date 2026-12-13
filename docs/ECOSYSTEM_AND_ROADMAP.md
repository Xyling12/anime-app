# Паспорт экосистемы и план работ AniPulse

Сводный документ, связывающий три репозитория платформы **AniPulse** в единый производственный конвейер и фиксирующий приоритетный план дальнейшей разработки от релиза `1.2.1` (`versionCode = 37`).

---

## 1. Состав экосистемы и конвейеры проверки

| Репозиторий | Назначение | Основная ветка | Автотесты и локальный гейт | CI / Security в GitHub Actions | Профильные скиллы Antigravity |
|---|---|---|---|---|---|
| [`anime-app`](../README.md) | Приложение Android / Планшеты / Android TV (`app/`) + API-шлюз `/alapi/*` (`server/`) | `main` | `node --test "server/tests/*.test.js"` (86 тестов), `./gradlew testDirectDebugUnitTest` (63 теста) | `ci.yml`, `security.yml` (Gitleaks, Semgrep Kotlin/Android, Trivy) | `anipulse-qa-devices`, `anipulse-release-deploy` |
| `../anipulse-web` | Боевой сайт `https://anipulsetv.ru` (Next.js 16.4, React 19, Tailwind CSS 4, `hls.js`) | `master` | `npm run check` (`eslint --max-warnings=0 && tsc --noEmit`), `npm run build`, `npm run check:site` | `ci.yml`, `docker-publish.yml` (BuildKit GHA cache), `deploy.yml`, `security.yml` | `anipulse-parity` |
| `../AnimuPuls_TG` | Telegram Forum-бот, VK-автопостинг и генератор YouTube Shorts / VK Клипов / TikTok | `main` | `.\.venv\Scripts\python.exe -m pytest tests -m "not network" -q` (386 тестов) | `ci.yml` (Python 3.12/3.13 + LF/bash check), `security.yml` (Gitleaks, Semgrep Python, Trivy) | `anipulse-tg-ops` |

### Предполётная проверка экосистемы (`preflight.ps1`)

Перед началом крупной задачи и перед серией коммитов запускается единый скрипт:

```powershell
# Быстрая диагностика (< 2 сек): память ОС, git-статус, core.hooksPath=.githooks, синхронизация версий
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1

# Полный последовательный прогон всех контуров (Gateway -> TG Bot -> Web -> Android + остановка демона Gradle)
powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunTests
```

### Четыре синхронизируемых манифеста версий

При каждом повышении версии приложения все четыре файла обновляются атомарно:
1. `anime-app/app/build.gradle.kts` (`versionCode`, `versionName`) — *требует подтверждения владельца по правилам защиты файлов*;
2. `anime-app/server/app-version.json` (`versionCode`, `versionName`);
3. `anime-app/server/deploy/app-version.json` (`versionCode`, `versionName`);
4. `anipulse-web/src/lib/app-meta.ts` (`APP_VERSION`, `APP_UPDATED_DATE`, `APP_UPDATED_LABEL`).

---

## 2. Зафиксированная точка старта (декабрь 2026, релиз `1.2.0`)

1. **Единый визуальный стандарт Obsidian Cinema и 12 иллюстрированных аниме-аватаров (`avatar_0`..`avatar_11`)** внедрены и проверены вживую на десктопном и мобильном вебе, планшете и смартфоне (BlueStacks), а также на физической приставке Android TV (`Xiaomi Mi TV Stick`, `armeabi-v7a`, Android 14).
2. **Отказоустойчивость постеров и локальной разработки**: цепочка резервной загрузки обложек (`Shikimori -> /alapi/poster/{id} -> плейсхолдер`) синхронизирована между сайтом и Android/TV; на вебе устранён dev-CORS через same-origin `/alapi/:path*` и обход `localhost` в `sw.js` (`anipulse-cache-v6`).
3. **Готовые релизные артефакты**: подписанные `AniPulse-1.2.0-direct-release.apk` и `AniPulse-1.2.0-rustore-release.apk` (`versionCode = 36`).
4. **Контуры защиты**: во всех трёх репозиториях включён `.githooks/pre-commit`, настроены `.gitattributes` (строгий LF для shell-скриптов, хуков и systemd-юнитов), секреты вынесены в `C:\Users\user\.secrets\` (DPAPI).

---

## 3. План дальнейших работ (по этапам и отдаче)

### Этап 0.1. Выкладка релиза `1.2.1` (`versionCode = 37`, 13 декабря 2026)
- [x] **Сайт `anipulsetv.ru`**: выкачены векторные анимированные рамки «Хранителя», чистая оплата ЮMoney с `/alapi/donate/pay`, 17-й медальон `patron.webp`, тосты достижений, автопропуск эндинга, блок «Хранители AniPulse» на Главной, выровненные селекты плеера, честная индикация 1080p, плашка о предстоящем сбросе рейтинга зрителей и обновлённый GEO `llms-full.txt` (`687b708`).
- [x] **Сервер / шлюз `/alapi` и OTA**: выкачены `gateway.js`, `anilibria-match.js` (фоновый ID-индекс каталога AniLiberty), `donate.js`, `AniPulse-v1.2.1.apk` (`14 919 855 Б`) и `app-version.json` (`versionCode = 37`, `versionName = "1.2.1"`). Проверены `200 OK` на `/alapi/app-version` и `HEAD /alapi/apk`.
- [x] **RuStore**: подписанный `AniPulse-1.2.1-rustore-release.apk` (`versionCode = 37`) выгружен (`version_id = 2065024520`, `INSTANTLY`) и отправлен на модерацию (`code=OK`).
- [x] **4PDA (`showtopic=1130694`, пост `#1`)**: обновлены версия `1.2.1 (сборка 37)`, дата `13.12.2026`, чейнджлог, 4 свежих скриншота `1.2.1` и `AniPulse-1.2.1-direct-release.apk` (`36764462`); `1.2.0` перенесён в «Прошлые версии», старые неиспользуемые скриншоты удалены.
- [x] **Telegram (`@anipulsetv`, топик `⚡ Обновление`)**: выложены 4-фото альбом с описанием `1.2.1` и `AniPulse-1.2.1-direct-release.apk`, топик закрыт обратно.
- [x] **Яндекс ТВ (YaOS)** (`9ba05630-a96c-45f9-9f91-3b1e877e2a3b`): под аккаунтом разработчика загружен `AniPulse-1.2.1-rustore-release.apk` (`1.2.1`, сборка `37`, `minSdk = 26`), заполнены заметки версии и комментарий модератору, релиз отправлен на модерацию (`на модерации`, `HTTP 200`).

### Этап 0. Выкладка релиза `1.2.0` и релизные публикации
- [x] Отправлены коммиты `1.2.0` (`versionCode = 36`) в `origin` (`anipulse-web` `master`, `anime-app` `main`, `AnimuPuls_TG` `main`).
- [x] Пройдены `Build and Push Docker Image` -> `Deploy to production` для `anipulsetv.ru` (`1.2.0` в проде) и `npm run check:site` (0 ошибок, 6090 URL в sitemap).
- [x] Обновлена шапка официальной темы на **4PDA** (`1.2.0`, сборка `36`, `AniPulse-1.2.0-direct-release.apk`, ID `36712182`, 5 свежих скриншотов). *(DTF исключён — бан площадки.)*
- [x] Опубликовано обновление `1.2.0` в **Telegram** (`@anipulsetv`, топик `⚡ Обновление`: 4-фото альбом + `AniPulse-1.2.0-direct-release.apk`).
- [x] Полностью заполнен и сохранён черновик `1.2.0` в консоли **Яндекс ТВ (YaOS)** (`9ba05630-a96c-45f9-9f91-3b1e877e2a3b`, `AniPulse-1.2.0-rustore-release.apk`, обложка `770×436`, иконка `500×500`, 4K-фон, 4 скриншота `1920×1080`, `eula.html`, `privacy.html`) — ожидает клика владельца «Отправить на модерацию».
- [x] Подписанный `AniPulse-1.2.0-rustore-release.apk` (`versionCode = 36`) выгружен в **RuStore** (`version_id = 2065010210`, `INSTANTLY`) и отправлен на модерацию (`code=OK`).
- [ ] После выхода `1.2.0` в RuStore: выполнить **сброс рейтинга** (по уточнению владельца) и выложить на VPS обновлённый `server/gateway.js` + `server/kodik-dubs.js` + `AniPulse-1.2.0-direct-release.apk` под `/alapi/apk` и `AnimuPuls_TG`, сверив прод через `server/deploy/check-deploy-drift.sh`.

### Этап 1. Точность видеоконвейера и API-шлюза (`server/` + плееры)
- [x] **`/alapi/kodik-dubs` (`server/kodik-dubs.js`, `server/gateway.js`)**: возвращает количество доступных серий (`episodesCount`) отдельно для каждой студии озвучки (объединение `/get-player` + `/search`), покрыто тестами `server/tests/kodik-dubs.test.js`.
- [x] **`/alapi/kodik` (`server/gateway.js`)**: отдаёт явный HTTP `404` (`episode not found`, `lastEpisode`) при запросе несуществующего номера серии вместо возврата потока последней доступной серии апстримом.
- [x] **Симметричная поддержка в клиентах (`anipulse-web` + `anime-app`)**: число переведённых серий (`· N сер.`) выводится рядом с названием озвучки в селекторах (`TitleClient.tsx`, `Player.tsx`, `TitleScreen.kt`, `PlayerScreen.kt`); при `404` оба плеера сообщают точную причину и предлагают переключение на студии, у которых серия уже вышла.

### Этап 2. Удержание зрителей и паритет пользовательских сценариев
- [x] **Индикатор «Новая серия»**: подсветка вышедшего продолжения добавлена в ленте «Продолжить просмотр» и в разделе «Моё -> Смотрю» синхронно на сайте (`ContinueRow.tsx`, `MyClient.tsx`), смартфонах, планшетах и Android TV (`HomeScreen.kt`, `LibraryScreen.kt`).
- [x] **Экран завершения тайтла («Что смотреть дальше»)**: при окончании финальной серии плееры показывают подборку похожих тайтлов (`similar`) рядом с кнопкой продолжения франшизы (Web `Player.tsx` + Compose `PlayerScreen.kt` с поддержкой фокуса D-pad на ТВ).
- [ ] **Уведомления о выходе серий (серверные web push)**: расширение push-уведомлений в браузере (в Telegram-боте персональные уведомления `/sub` уже реализованы в Этапе 4).

### Этап 3. Поисковая видимость (SEO / GEO) и органический трафик (`anipulse-web`)
- [ ] **Вебмастер и Search Console**: подтвердить права в Яндекс Вебмастере, отправить индексный `sitemap.xml` в Яндекс и Google, включить обход по счётчику Метрики (после деплоя).
- [x] **Достоверный `lastmod` в `sitemap.xml` (`src/lib/sitemap-data.ts`)**: убран фиктивный штамп времени генерации `now`; для онгоингов дата рассчитывается от `aired_on` и `episodes_aired`, а в индексе шард `static` привязан к `APP_UPDATED_DATE`.
- [x] **Расширение посадочных и семантики тайтлов**: добавлена годовая посадочная полнометражных фильмов `/anime-filmy-2026` (`landings.ts`, `llms.txt`), в дополнение к `/kitajskoe-anime` и естественным русским сезонам `seasonTitle` в `franchise.ts`.
- [ ] **Контроль AI-цитируемости (`llms.txt`, JSON-LD)**: регулярная пост-деплой проверка через `npm run check:site`.

### Этап 4. Развитие комьюнити и видеоконвейера (`AnimuPuls_TG`)
- [x] **Кросс-платформенные переходы `Сайт/Приложение <-> Telegram`**: inline-карточки и уведомления ведут на прямые страницы `https://anipulsetv.ru/anime/{id}`.
- [x] **Подписки и команды в боте**: реализованы `/sub`, `/unsub`, `/subs` с рассылкой личных уведомлений при выходе серий (`shikimori_releases`) и inline-режим `@bot <название>` (`bot/handlers/inline.py`, `subscriptions.py`, `tests/test_inline_and_subscriptions.py`).
- [x] **Очистка YouTube-канала и перевод OAuth в Production (`AniPulseTvRu`, `@anipulsetvru`)**: удалены старые игровые стримы (остались `20` публичных Shorts, `287` подписчиков), скрыты 2 ролика с глобальным блоком Content ID, GCP-проект `anipulse-shorts` переведён в **In production**, обновлённый токен синхронизирован на бот-VPS в `/etc/anipulse/secrets/youtube-token.json`.
- [x] **Апгрейд удержания и защиты Shorts (`shorts/moment.py`, `shorts/trailer.py`, `shorts/uploader.py`)**: моменты `12–20 с` с хук-заголовком в кадре, русскими `.ass`-субтитрами через Gemini Flash, бесшовным циклом без endcard/fade-in и интригой в описании (название — в первом комментарии), отбор топ-трейлеров по рейтингу Shikimori, автоскрытие при Content ID-блоках, график 2 Shorts/день (`10:00 UTC` трейлер + `15:00 UTC` момент). Первый ролик нового формата (`vXk_jyFbM8I`) успешно опубликован в YouTube, VK и TikTok.
- [ ] **Оценка метрик удержания Shorts**: через 5–7 дней (10–14 роликов нового формата) сравнить досмотры и переходы с канала в YouTube Studio.
- [ ] **Точный трекинг конверсий (опционально)**: добавить UTM `?utm_source=youtube&utm_medium=profile` в ссылку сайта и отдельную invite-ссылку Telegram в профиле `AniPulseTvRu`.

### Этап 5. Расширение покрытия 1080p (Full HD) без хранения видеофайлов
- [x] **Серверный индекс `shikimori_id -> AniLibria 1080p` (`server/anilibria-match.js`, `/alapi/anilibria-find`)**: кэшированный подбор релиза AniLibria строго по `shikimori.id` / `mal.id` с фолбэком по названию с проверкой номера сезона; симметричная метка `1080p` в селекторах озвучек (`TitleDubs.tsx`, `TitleClient.tsx`, `Player.tsx`, `AnilibriaSource.kt`, `VideoModels.kt`).
- [ ] **Дополнительные внешние FHD-источники (`1080p` HLS)**: аудит и подключение открытых внешних CDN-источников с прямыми `1080p` потоками (сохраняя юридический статус агрегатора без хранения видеосегментов на серверах AniPulse и с нулевым расходом исходящего трафика VPS).
- [x] **Клиентский риалтайм-апскейл `Anime4K`**: однопроходный шейдер усиления контуров 2D-анимации внедрён симметрично на сайте (`Anime4KCanvas.tsx` на WebGL2) и в Android/TV (`Anime4KSurfaceView.kt` на OpenGL ES 2.0) с тумблером в настройках плеера и профиля (выключен по умолчанию).

### Этап 6. Экосистема добровольной поддержки без рекламы (Ad-Free Patronage) и релиз `1.2.1`
- [x] **Серверный контур меценатов и вебхук ЮMoney (`server/donate.js`, `/alapi/donate/*`, `/alapi/profile/supporter`, `/alapi/admin/supporter`)**: SHA-1 проверка уведомлений ЮMoney, серверный редирект `/alapi/donate/pay` на `requestId`, идемпотентность по `operation_id`, автовыдача статуса «Хранитель» по метке `ap_<userId>`, легендарное 17-е достижение `patron` с собственным золотым медальоном (`patron.webp` / `badge_patron.webp`) и синхронизация 4 векторных анимированных аниме-рамок (`kitsune` / `sakura` / `neon` / `crimson` / `none`).
- [x] **Страница `/support`, Главная, админка и диалог с QR-кодом для Android TV**: выбор суммы (`100–1000 ₽`), оплата картой РФ (`AC`) или кошельком ЮMoney (`PC`), живая примерка рамок на сайте, телефоне и ТВ, лента «Хранители AniPulse» на Главной, админ-карточка ручной выдачи/отзыва по нику на сайте и в приложении.
- [x] **Удержание без давления и достижения**: однократное окно «5 серий без единой рекламы» (кулдаун 45 дней, скрыто у Хранителей, фокус ТВ-пульта на продолжении), спокойная полоска в конце сезона (14 дней), всплывающие тосты новых достижений (`AchievementToast.tsx` + `AchievementToast.kt`), автопропуск эндинга и офлайн-загрузки серий на Android TV (`EpisodeDownloadsDialog.kt`).
- [x] **Активация боевого вебхука ЮMoney и CSP на VPS**: выложены `gateway.js`, `donate.js`, `anilibria-match.js`, `kodik-dubs.js`, секрет в `/opt/anipulse/yoomoney-secret` (`0600`), HTTP-уведомления включены и проверены (`200` / `403`), `Caddyfile` разрешает `form-action 'self' https://yoomoney.ru`.
