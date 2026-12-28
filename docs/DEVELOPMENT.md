# Сборка и разработка

Перед продолжением работ по аудиту открой [план стабилизации и команды проверок](STABILIZATION.md). Короткая проверка из корня anime-app — `node scripts/stabilize.mjs check`.

## Требования

| Компонент | Требуется |
|---|---|
| Android / Android TV (`app/`) | JDK 17, Android SDK 35, Build Tools 35.0.1 |
| API-шлюз (`server/`) | Node.js 22+ (внешних npm-зависимостей нет) |
| Веб-клиент (`anipulse-web`, отдельный репозиторий) | Node.js 22+, `pnpm 11` (или `npm`) |

## Первый запуск

```bash
git clone https://github.com/Xyling12/anime-app.git
cd anime-app
git config core.hooksPath .githooks   # локальная проверка коммитов на секреты
cp gradle.properties.example gradle.properties
```

## Android и Android TV

В проекте настроены два продуктовых варианта (`flavor`):
- `direct` — прямая сборка для сайта (`ENABLE_OTA = true`, проверяет обновления через `/alapi/app-version`);
- `rustore` — сборка для магазина RuStore (`ENABLE_OTA = false`).

Основные задачи Gradle:

```bash
./gradlew assembleDirectDebug          # отладочный APK → app/build/outputs/apk/direct/debug/
./gradlew testDirectDebugUnitTest      # модульные тесты
./gradlew lintDirectDebug              # Android Lint
./gradlew assembleDirectRelease        # подписанный release APK для сайта
./gradlew assembleRustoreRelease       # подписанный release APK для RuStore
```

Файл подписи release-сборки ищется по порядку в `ANIPULSE_KEYSTORE_PROPS`, `~/.secrets/anipulse/keystore.properties` или `keystore.properties` в корне проекта (в git не входит):

```properties
storeFile=/абсолютный/путь/anipulse-release.jks
storePassword=...
keyAlias=...
keyPassword=...
releaseCertSha256=AA:BB:CC:...
```

Если файла нет, release соберётся неподписанным — сборка не упадёт.

`releaseCertSha256` — SHA-256 отпечаток сертификата подписи, по которому приложение на старте проверяет целостность APK (`AppIntegrity`). Получить отпечаток:

```bash
keytool -list -v -keystore anipulse-release.jks -alias <ваш-алиас> | grep "SHA256:"
```

Если строка пустая или ключа нет, проверка целостности выключается для совместимости со сборками из публичных исходников. **Для боевого релиза поле обязательно.**

Версия приложения (`versionCode` / `versionName`) задаётся в [`app/build.gradle.kts`](../app/build.gradle.kts), версии библиотек — в [`gradle/libs.versions.toml`](../gradle/libs.versions.toml).

> **Примечание для Windows:** запускайте сборку Gradle и сборку сайта (`next build`) последовательно и останавливайте демон `./gradlew --stop` после завершения задач, чтобы избежать исчерпания виртуальной памяти ОС.

## API-шлюз

```bash
node --test "server/tests/*.test.js"   # весь набор (76 тестов)
node --test server/tests/sync.test.js  # один файл
```

Тесты работают на встроенном раннере `node:test` и поднимают шлюз во временном каталоге, не затрагивая рабочие данные.

Для локального запуска шлюза используются конфигурационные файлы вне индекса git; их состав описан в [`server/deploy/DEPLOY.md`](../server/deploy/DEPLOY.md) (образец — `server/deploy/legal.example.json`).

## Веб-клиент (`anipulse-web`)

Веб-версия находится в отдельном репозитории `anipulse-web`:

```bash
cd ../anipulse-web
git config core.hooksPath .githooks
pnpm install
pnpm run check   # eslint --max-warnings=0 && tsc --noEmit
pnpm run build
```

## Конвенции

- Ветки: `feat/…`, `fix/…`, `docs/…`, `ops/…`.
- Коммиты — Conventional Commits на русском языке.
- Комментарии и пользовательские строки — на русском, идентификаторы в коде — на английском.
- Секреты, IP-адреса и учётные данные инфраструктуры в код и документацию не попадают: это проверяют [`.githooks/pre-commit`](../.githooks/pre-commit) и GitHub Actions ([`security.yml`](../.github/workflows/security.yml), [`ci.yml`](../.github/workflows/ci.yml)).

## Перед пул-реквестом или релизом

```bash
./gradlew testDirectDebugUnitTest lintDirectDebug
node --test "server/tests/*.test.js"
# в репозитории anipulse-web:
pnpm run check && pnpm run build
```
