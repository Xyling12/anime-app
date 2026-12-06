# Agent instructions

## Security-protected files (DO NOT MODIFY without explicit owner approval)

See [`CLAUDE.md`](CLAUDE.md) and [`docs/ANDROID_SECURITY.md`](docs/ANDROID_SECURITY.md) for threat model details. Never modify any of the following without asking the owner first:

- `app/src/main/java/com/anipulse/app/data/SettingsStore.kt` (`EncryptedSharedPreferences`, Base64 SQLCipher password)
- `app/src/main/java/com/anipulse/app/data/db/AppDatabase.kt` (SQLCipher encryption under Room)
- `app/src/main/java/com/anipulse/app/data/db/DatabaseKey.kt` (migration of unencrypted DBs on upgrade)
- `app/src/main/java/com/anipulse/app/data/AppIntegrity.kt`, `AnimeLibApp.kt`, `MainActivity.kt` (APK signature integrity checks)
- `app/src/main/res/xml/network_security_config.xml` and `app/src/main/AndroidManifest.xml` (`allowBackup=false`, `dataExtractionRules`, TLS config)
- `app/proguard-rules.pro` (`Log.v/d/i` stripping in release)
- `app/build.gradle.kts` (`abiFilters` ARM-only in release, signing & `RELEASE_CERT_SHA256`)

## Secret-handling rules

- Never print, commit, upload, paste into chat, or log any password, keystore credential, private key, access token, cookie, OAuth secret, database key, or infrastructure IP.
- Store operational secrets only outside project directories under `~/.secrets/` (e.g., `~/.secrets/anipulse/keystore.properties`).
- Inspect `git diff --cached` and run `.githooks/pre-commit` before committing.

## Cross-platform parity (Android / Android TV <-> Web)

- AniPulse is a unified product across Android / Android TV (`e:\project\project\anime-app`) and Web (`e:\project\project\anipulse-web`).
- Implement user-facing features, filters, player settings, profile controls, avatars/badges, and legal links symmetrically across both codebases (except platform-native capabilities like offline downloads, PiP, home widgets, or TV D-pad focus).
- Keep section names (`Главная`, `Каталог`, `Эфир`, `Моё`, `Профиль`), filter labels, and rating badges consistent across platforms.

## Build & QA conventions

- Product flavors: `direct` (OTA self-update enabled) and `rustore` (store-compliant, OTA disabled).
- Verify changes with `./gradlew testDirectDebugUnitTest` and `node --test "server/tests/*.test.js"`.
- On Windows, run Gradle builds and Next.js (`next build`) **sequentially**, and run `.\gradlew.bat --stop` after Gradle tasks to conserve virtual commit memory.
- When testing on physical Android TV devices where a signed release is installed, build `assembleDirectRelease` and upgrade with `adb install -r` to preserve user data and test R8/minified code.

## Response language & release communications

- Think and reason in English to save tokens; write all user-facing replies, plans, and summaries in Russian.
- Comments, commit messages, and UI strings are in Russian; code identifiers are in English.
- Prepare DTF devlogs and 4PDA topic updates in strict **No-Slop** Russian (concrete facts only, zero AI cliches or emoji spam) and always show a draft/preview before publishing.
