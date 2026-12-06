<div align="center">

<img src="branding/anipulse_icon_512.png" width="120" alt="AniPulse">

# AniPulse

**Аниме-сервис с русской озвучкой: приложение для Android и Android TV, API-шлюз и веб-клиент.**

[![Версия](https://img.shields.io/badge/version-1.1.2-8B5CF6)](CHANGELOG.md)
[![Платформа](https://img.shields.io/badge/Android%20%2F%20TV-8.0%2B-3DDC84?logo=android&logoColor=white)](#возможности)
[![Kotlin](https://img.shields.io/badge/Kotlin-Compose-7F52FF?logo=kotlin&logoColor=white)](#быстрый-старт)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)](#веб-клиент)
[![Лицензия](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Сайт](https://anipulsetv.ru) · [Что нового](CHANGELOG.md) · [Документация](docs/)

</div>

---

## Что это

AniPulse — бесплатный сервис для просмотра аниме с русской озвучкой. Каталог и метаданные берутся из [Shikimori](https://shikimori.one), видео — от нескольких источников за общим интерфейсом. Все внешние запросы проходят через собственный API-шлюз с кешированием и фильтрацией ответов.

Состав платформы:

| Компонент | Где находится | Стек |
|---|---|---|
| [`app/`](app) | Приложение для Android, планшетов и Android TV | Kotlin, Jetpack Compose, Media3, Room + SQLCipher, Hilt |
| [`server/`](server) | API-шлюз, сервис аккаунтов и синхронизации | Node.js 22 (стандартная библиотека), SQLite |
| `anipulse-web` | Отдельный репозиторий веб-клиента (`anipulsetv.ru`) | Next.js 16, React 19, TypeScript, Tailwind CSS 4, `hls.js` |

## Возможности

**Просмотр на смартфонах, планшетах и Android TV**
- Каталог Shikimori: поиск с подсказками, фильтры по формату, статусу и жанрам, цепочка резервной загрузки постеров
- Нативная поддержка **Android TV / Google TV**: баннер Leanback, управление обычным пультом D-pad с контрастной подсветкой фокуса, адаптивная сетка для ТВ и планшетов
- Плеер на Media3 ExoPlayer: выбор студии озвучки и субтитров, скорости `0.5x`–`2.0x`, автопропуск опенинга/повтора/эндинга по данным AniSkip, Picture-in-Picture
- Пакетное скачивание серий (`WorkManager`) и просмотр офлайн
- Посерийная синхронизация прогресса до секунды между веб-версией, смартфоном и ТВ

**Аккаунт и прогресс**
- Вход по e-mail, через VK ID и Яндекс ID
- Коллекция «Моё» («Смотрю», «В планах», «Просмотрено», «Подписки»), оценки от 1 до 10 и комментарии к тайтлам и сериям
- Система рангов, серий дней (стриков), таблица лидеров и 16 достижений
- 12 иллюстрированных аниме-аватаров и загрузка собственного аватара

**Оформление**
- Единая дизайн-система Obsidian Cinema в тёмной и светлой темах (Material 3)
- Виджет «Продолжить просмотр» на домашний экран Android

## Быстрый старт

### Android и Android TV

Требуется JDK 17 и Android SDK 35. Доступны два варианта сборки (`flavor`): `direct` (с поддержкой самообновления OTA) и `rustore` (для магазина RuStore без OTA).

```bash
git clone https://github.com/Xyling12/anime-app.git
cd anime-app
git config core.hooksPath .githooks
cp gradle.properties.example gradle.properties
./gradlew assembleDirectDebug
```

Готовый отладочный APK появится в `app/build/outputs/apk/direct/debug/`.

Release-сборка (`assembleDirectRelease` / `assembleRustoreRelease`) подписывается ключом из `~/.secrets/anipulse/keystore.properties` (либо `keystore.properties` в корне проекта, в git не входит). Без него release соберётся неподписанным — сборка не упадёт.

### API-шлюз

Внешних npm-зависимостей у шлюза нет — используется стандартная библиотека Node.js 22. Запуск автотестов:

```bash
node --test "server/tests/*.test.js"
```

Конфигурация окружения и выкладки описана в [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) и [`server/deploy/DEPLOY.md`](server/deploy/DEPLOY.md).

### Веб-клиент

Веб-клиент развивается в отдельном репозитории `anipulse-web` (Next.js 16 + `pnpm`) поверх того же шлюза `/alapi/*`.

## Документация

- [Паспорт экосистемы и план работ](docs/ECOSYSTEM_AND_ROADMAP.md) — сводная карта всех трёх репозиториев, предполётная проверка `scripts/preflight.ps1` и этапы дальнейшей разработки
- [Архитектура](docs/ARCHITECTURE.md) — устройство Android/TV-клиента, API-шлюза и их взаимодействие с сайтом
- [Сборка и разработка](docs/DEVELOPMENT.md) — окружение, варианты сборок, тесты, конвенции
- [Выкладка на прод](server/deploy/DEPLOY.md) — деплой шлюза, Caddy и веб-клиента
- [Защита данных в Android-клиенте](docs/ANDROID_SECURITY.md) — модель угроз и защитные механизмы
- [Указания для разработчиков и агентов](CLAUDE.md) — инварианты безопасности и паритет платформ
- [Безопасность](SECURITY.md) — как сообщить об уязвимости
- [Как участвовать](CONTRIBUTING.md)
- [Список изменений](CHANGELOG.md)

## Правовая информация

AniPulse не хранит и не раздаёт видеофайлы. Приложение и сайт отображают контент сторонних общедоступных источников, права на который принадлежат их владельцам. Обращения правообладателей — на странице [«Правообладателям»](https://anipulsetv.ru/for-right-holders).

## Лицензия

[MIT](LICENSE) © Xyling12
