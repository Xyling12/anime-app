# Паспорт экосистемы и план работ AniPulse

Сводный документ, связывающий три репозитория платформы **AniPulse** в единый производственный конвейер и фиксирующий приоритетный план дальнейшей разработки от точки старта `1.1.2` (`versionCode = 35`).

---

## 1. Состав экосистемы и конвейеры проверки

| Репозиторий | Назначение | Основная ветка | Автотесты и локальный гейт | CI / Security в GitHub Actions | Профильные скиллы Antigravity |
|---|---|---|---|---|---|
| [`anime-app`](../README.md) | Приложение Android / Планшеты / Android TV (`app/`) + API-шлюз `/alapi/*` (`server/`) | `main` | `node --test "server/tests/*.test.js"` (76 тестов), `./gradlew testDirectDebugUnitTest` | `ci.yml`, `security.yml` (Gitleaks, Semgrep Kotlin/Android, Trivy) | `anipulse-qa-devices`, `anipulse-release-deploy` |
| `../anipulse-web` | Боевой сайт `https://anipulsetv.ru` (Next.js 16.4, React 19, Tailwind CSS 4, `hls.js`) | `master` | `npm run check` (`eslint --max-warnings=0 && tsc --noEmit`), `npm run build`, `npm run check:site` | `ci.yml`, `docker-publish.yml` (BuildKit GHA cache), `deploy.yml`, `security.yml` | `anipulse-parity` |
| `../AnimuPuls_TG` | Telegram Forum-бот, VK-автопостинг и генератор YouTube Shorts / VK Клипов / TikTok | `main` | `.\.venv\Scripts\python.exe -m pytest tests -m "not network" -q` (381 тест) | `ci.yml` (Python 3.12/3.13 + LF/bash check), `security.yml` (Gitleaks, Semgrep Python, Trivy) | `anipulse-tg-ops` |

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

## 2. Зафиксированная точка старта (декабрь 2026, релиз `1.1.2`)

1. **Единый визуальный стандарт Obsidian Cinema и 12 иллюстрированных аниме-аватаров (`avatar_0`..`avatar_11`)** внедрены и проверены вживую на десктопном и мобильном вебе, планшете и смартфоне (BlueStacks), а также на физической приставке Android TV (`Xiaomi Mi TV Stick`, `armeabi-v7a`, Android 14).
2. **Отказоустойчивость постеров и локальной разработки**: цепочка резервной загрузки обложек (`Shikimori -> /alapi/poster/{id} -> плейсхолдер`) синхронизирована между сайтом и Android/TV; на вебе устранён dev-CORS через same-origin `/alapi/:path*` и обход `localhost` в `sw.js` (`anipulse-cache-v6`).
3. **Готовые релизные артефакты**: подписанный `app/build/outputs/apk/direct/release/AniPulse-1.1.2-direct-release.apk` (`versionCode = 35`) собран и проверен обновлением поверх боевой версии (`adb install -r`) с сохранением зашифрованной базы SQLCipher.
4. **Контуры защиты**: во всех трёх репозиториях включён `.githooks/pre-commit`, настроены `.gitattributes` (строгий LF для shell-скриптов, хуков и systemd-юнитов), секреты вынесены в `C:\Users\user\.secrets\` (DPAPI).

---

## 3. План дальнейших работ (по этапам и отдаче)

### Этап 0. Выкладка релиза `1.1.2` и релизные публикации
- [ ] Отправить накопленные локальные коммиты в `origin` (`anipulse-web` `master` и `anime-app` `main`, а также `AnimuPuls_TG` `main`) по отмашке владельца.
- [ ] Проконтролировать прохождение `Build and Push Docker Image` -> `Deploy to production` для `anipulsetv.ru` и прогнать `npm run check:site`.
- [ ] Выложить обновлённый `server/gateway.js` и свежий `AniPulse-1.1.2-direct-release.apk` под `/alapi/apk`, сверить прод через `server/deploy/check-deploy-drift.sh`.
- [ ] Собрать `assembleRustoreRelease` и подготовить выгрузку в RuStore (`scripts/rustore_publish.py`).
- [ ] Подготовить на согласование черновики поста-девлога на **DTF** и обновления шапки темы на **4PDA** (строгий No-Slop, микс скриншотов Web + смартфон + Android TV, без автопубликации).

### Этап 1. Точность видеоконвейера и API-шлюза (`server/` + плееры)
- [ ] **`/alapi/kodik-dubs` (`server/gateway.js`)**: возвращать количество доступных серий (`episodesCount` / `lastEpisode`) отдельно для каждой студии озвучки, чтобы интерфейс заранее показывал, до какой серии доведён конкретный дубляж.
- [ ] **`/alapi/kodik` (`server/gateway.js`)**: отдавать явный HTTP `404` при запросе несуществующего номера серии вместо возврата потока последней доступной серии апстримом; покрыть регрессионными тестами в `server/tests/`.
- [ ] **Симметричная поддержка в клиентах (`anipulse-web` + `anime-app`)**: отображать число переведённых серий рядом с названием озвучки в селекторе (`SelectMenu.tsx` на сайте, `TitleScreen.kt` / OSD `PlayerScreen.kt` на Android и Android TV) и предлагать переключение озвучки, если в выбранной студии нужная серия ещё не вышла.

### Этап 2. Удержание зрителей и паритет пользовательских сценариев
- [ ] **Индикатор «Новая серия»**: подсветка вышедшего продолжения в ленте «Продолжить просмотр» и во вкладке «Моё -> Смотрю» синхронно на сайте, смартфонах и Android TV.
- [ ] **Экран завершения тайтла («Что смотреть дальше»)**: при окончании финальной серии показывать подборку связанных сезонов франшизы и похожих тайтлов вместо простого останова плеера (Web `Player.tsx` + Compose `PlayerScreen.kt` с поддержкой D-pad фокуса на ТВ).
- [ ] **Уведомления о выходе серий**: развитие фоновых и серверных уведомлений для тайтлов со статусом «Смотрю» / «Подписки» (Android `notify/`, веб-колокольчик `/notifications`, опциональная связка с Telegram-ботом).

### Этап 3. Поисковая видимость (SEO / GEO) и органический трафик (`anipulse-web`)
- [ ] **Вебмастер и Search Console**: подтвердить права в Яндекс Вебмастере, отправить индексный `sitemap.xml` в Яндекс и Google, включить обход по счётчику Метрики.
- [ ] **Достоверный `lastmod` в `sitemap.xml` (`src/lib/sitemap-data.ts`)**: заменить штамп текущего времени генерации на реальные даты обновления тайтлов (`updated_at` / дата выхода серии), чтобы поисковые роботы учитывали приоритет переобхода.
- [ ] **Расширение посадочных и семантики тайтлов**: естественные русские обозначения сезонов («2 сезон», «все серии подряд») в заголовках/метаданных карточек и дополнительные тематические посадочные под высокочастотный спрос (дунхуа / китайское аниме, полнометражные фильмы по годам).
- [ ] **Контроль AI-цитируемости (`llms.txt`, JSON-LD)**: регулярная проверка структуры `TVSeries` / `Movie` / `BreadcrumbList` / `FAQPage` и доступности SSR-разметки для поисковых и AI-краулеров.

### Этап 4. Развитие комьюнити и видеоконвейера (`AnimuPuls_TG`)
- [ ] **Кросс-платформенные переходы `Сайт/Приложение <-> Telegram`**: прямые ссылки из постов бота на карточки тайтлов `https://anipulsetv.ru/anime/{id}` (с поддержкой `OpenInAppLink` / App Links) и обсуждение онгоингов по топикам супергруппы.
- [ ] **Подписки и команды в боте**: персональные уведомления о выходе новых серий выбранных онгоингов и inline-поиск карточек тайтлов.
- [ ] **Масштабирование конвейера Shorts / VK Клипов / TikTok (`shorts/`)**: расширение шаблонов коротких моментов (15–22 с) и трейлерных нарезок, контроль удержания и автоматическая фильтрация роликов с ограничениями Content ID.
