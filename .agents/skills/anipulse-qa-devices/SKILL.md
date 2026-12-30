---
name: anipulse-qa-devices
description: >-
  Use this skill when building or testing AniPulse on Windows, running local
  web preview, testing VPN/mirror failover, testing Android phone/tablet layouts
  in BlueStacks, or deploying and verifying Android TV builds over ADB / Wi-Fi
  debugging on physical TV devices.
---

# AniPulse Windows Build, Emulator & Android TV QA Runbook

Сначала сверь [текущие ограничения](../../../docs/STABILIZATION.md). При паузе APK не запускай Android, Gradle, ADB, установку и общий прогон. Разрешённые проверки Web выполняй изолированно. Для [Q3–Q4](../../../docs/QUALITY_PLAN.md) запиши платформу, сборку, исходное состояние, действия, ожидаемый результат и число повторов. Эмулятор, WebKit и реальное устройство отмечай отдельно. Название NL в параметрах зеркала относится к узлу DE.

## 1. Windows Memory, PowerShell & SSH Lifecycle Rules

1. **Sequential Builds Only**: Never run Kotlin/R8 Gradle tasks (`gradlew.bat`) in parallel with `next build` or while memory-starved — Windows commit limit exhaustion causes Win32 error `1455` (`ERROR_COMMITMENT_LIMIT`).
   - Check available commit memory first:
     `powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1`
   - Always stop Gradle daemons immediately after Gradle finishes:
     `Set-Location e:\project\project\anime-app; .\gradlew.bat --stop`
   - When free virtual commit memory is below `6 GB`, run release tasks sequentially with `--no-daemon --max-workers=1 "-Dorg.gradle.jvmargs=-Xmx1792m -XX:MaxMetaspaceSize=512m" "-Dkotlin.daemon.jvm.options=-Xmx1024m"` to prevent Kotlin/R8 `Connection reset` / `hs_err_pid*.log` crashes.
2. **Daemon Lifecycle in `run_command`**:
   - Non-daemon `run_command` calls kill spawned child processes when the command exits.
   - Always launch long-lived processes (`pnpm run dev`, BlueStacks `HD-Player.exe --instance Pie64`, `adb nodaemon server`) with `IsDaemon: true`, and terminate them cleanly via `manage_task` (`kill`) when QA finishes (and verify `HD-Player` process exited).
3. **PowerShell 5.1 & SSH CRLF Rules**:
   - Do not use `&&` or `||` in PowerShell; chain with `;` and check `$LASTEXITCODE`.
   - Never pipe multiline PowerShell strings or Python `subprocess.run(..., text=True)` into `ssh ... "bash -s"` — Windows `\r\n` injects `\r` into Linux commands (`Unit caddy\x0d.service not found`, `curl: (3) URL rejected`). Always pass `input=script.replace("\r\n", "\n").encode("utf-8")` in binary mode.
   - Never redirect binary output with `>` (`adb exec-out screencap -p > out.png` corrupts PNG headers via UTF-16LE). Capture screenshots via `adb shell screencap -p /sdcard/sc.png; adb pull /sdcard/sc.png <dest>; adb shell rm /sdcard/sc.png`.

## 2. Local-First Verification Gate & Web Preview (`anipulse-web`)

0. **Mandatory Local-First Rule (All 3 Repos)**: ALWAYS verify changes locally BEFORE pushing or deploying to production VPS:
   - **Web (`anipulse-web`)**: `pnpm run check; pnpm run build` -> run `QA_OFFLINE=1` Playwright (`pnpm run test:e2e`, 5 viewports × 3 themes in local sandbox) or inspect Desktop (`1280x860`) AND Mobile (`390x844`) visually BEFORE `git push`.
   - **Gateway (`anime-app/server`)**: `node --test "server/tests/*.test.js"` + `preflight.ps1` + `security-check.ps1 -Strict` + `node scripts/q1-verify.mjs --all-server` BEFORE `scp` to Moscow VPS.
   - **Android / TV (`anime-app`)**: Gradle unit tests (`direct` + `rustore`) + BlueStacks (`1920x1080` & `720x1520` via `android_qa_runner.py`) BEFORE commit / release (strictly after APK pause lifts).
   - **TG/VK Bot (`AnimuPuls_TG`)**: `scripts\preflight.ps1 -StrictUx -StrictVk` (LF, `defusedxml`, `compileall`, offline `pytest`, `local_bot_check.py`, `local_vk_check.py`) BEFORE DE VPS rollout.

1. Start dev server as daemon in `e:\project\project\anipulse-web`: `pnpm run dev` (`http://localhost:3000`).
   - Browser calls route via same-origin `/alapi/:path*` (`browserGateway()`), and `public/sw.js` bypasses `localhost`.
2. Проверь интерфейс в перечисленных режимах. Для независимой сверки по поручению владельца приложи проверяемый сценарий.
   - Desktop Dark & Light (`1280x860` — verify `.cinema-sidebar` fits without clipping bottom `"Профиль / Войти"`, `.watch-player.has-comments` toolbar fits without clipping `"Настройки"` / `"?"`, `HomeHero` carousel arrows/dots/auto-advance work).
   - Mobile (`390x844` — verify `.cinema-mobile-nav` blur/opacity, touch swipe on `HomeHero`, and zero horizontal overflow).
   - Zero console errors, zero hydration mismatches, zero hardcoded `anipulsetv.ru/alapi` client requests.
3. **Production & VPN Mirror Check**:
   - Direct RU (`https://anipulsetv.ru`): run `pnpm run check:site` -> must pass with `0 errors`; video streams point directly to RU CDNs (`cache-rfn*.libria.fun` / `*.solodcdn.com`).
   - DE Mirror (`https://anipulsetv.duckdns.org:8443`): verify `/alapi/app-version` returns `200`, AniLiberty streams rewrite to `cache.libria.fun` (Cloudflare US), and Kodik streams rewrite to signed `https://anipulsetv.duckdns.org:8443/hls/<exp>/<sig>/...` (`200` on valid signature, `403` on tampered signature).

## 3. BlueStacks Emulator QA (Tablet & Smartphone)

1. Ensure free Windows virtual commit memory is `>= 4500 MB` before launching BlueStacks (`Pie64` reserves `4096 MB`).
2. Start BlueStacks via `Start-Process -FilePath "C:\Program Files\BlueStacks_nxt\HD-Player.exe" -ArgumentList "--instance","Pie64" -Wait` with `IsDaemon: true` (`-Wait` is required in PowerShell because GUI binaries return immediately otherwise and the job object kills the emulator), then `adb connect 127.0.0.1:5555` and wait for `sys.boot_completed = 1`.
   - Use `python e:\project\project\anime-app\scripts\android_qa_runner.py --mode bluestacks --apk <apk> --out qa-report` for automated Phone (`720x1520`) + Tablet (`1920x1080`) walkthroughs (temporarily sets `animator_duration_scale 0` so `uiautomator dump` never hangs on infinite `AnimeAvatarFrame` animations, wakes & pauses `PlayerScreen` so live `SurfaceView` playback never blocks `uiautomator` when inspecting `WatchParty` / `PlayerSettings`, and restores all display & animation settings in `finally`).
   - For physical Android TV D-pad pass (once connected over Wi-Fi ADB): `python e:\project\project\anime-app\scripts\android_qa_runner.py --mode tv --serial <ip:port> --out qa-report` (never mutates `wm size`/`wm density`/animations or uninstalls).
3. Install `directDebug` or `directRelease`:
   `adb -s 127.0.0.1:5555 install -r app\build\outputs\apk\direct\debug\AniPulse-*-direct-debug.apk`
4. Test both form factors:
   - **Tablet (`NavigationRail`)**: `adb -s 127.0.0.1:5555 shell wm size 1920x1080; adb -s 127.0.0.1:5555 shell wm density 240`
   - **Compact Phone (`BottomNavigationBar`)**: `adb -s 127.0.0.1:5555 shell wm size 720x1520; adb -s 127.0.0.1:5555 shell wm density 240`
5. **Mandatory Cleanup**: Always restore BlueStacks display settings before finishing:
   `adb -s 127.0.0.1:5555 shell wm size reset; adb -s 127.0.0.1:5555 shell wm density reset; adb -s 127.0.0.1:5555 shell settings put system accelerometer_rotation 1`

## 4. Physical Android TV QA (Xiaomi Mi TV Stick / Leanback)

1. **Safety Rules on Physical TV**:
   - **NEVER** run `wm size`, `wm density`, `settings put`, or `adb uninstall com.anipulse.app` on the user's physical TV (uninstalling wipes the encrypted SQLCipher watch history & account session).
   - Physical TV has signed release builds installed (`armeabi-v7a`, `1920x1080` @ `320dpi` = `960x540dp`, `leanback=true`). Always build signed `assembleDirectRelease` (uses `~/.secrets/anipulse/keystore.properties` automatically — never read or print files inside `.secrets`!) and upgrade in place with `adb -s <tv-serial> install -r`.
2. **Wi-Fi Debugging Connection**:
   - Keep `adb nodaemon server` alive in an `IsDaemon: true` task while testing.
   - Discover ports via `adb mdns services` (`_adb-tls-pairing._tcp` for `adb pair <ip>:<port> <code>`, `_adb-tls-connect._tcp` for automatic/manual connect).
3. **D-Pad & TV Checklist**:
   - Navigate exclusively via `adb shell input keyevent` (`KEYCODE_DPAD_UP/DOWN/LEFT/RIGHT`, `KEYCODE_DPAD_CENTER`, `KEYCODE_BACK`).
   - Verify visible `tvFocusHighlight` border on rails, filter chips, episode cards, offline download dialog (`EpisodeDownloadsDialog.kt`), QR donation sheet, and player OSD buttons (`SkipNext`, dubs, quality, speed, Anime4K).
   - Check `adb -s <tv-serial> logcat -d AndroidRuntime:E *:S` -> must have `0` crashes.

## 5. Global QA Pipeline, Sandbox & Canary Standards

See full specification in `docs/GLOBAL_QA_SPEC.md`. Always uphold these guardrails when running or extending Global QA:

1. **Package Manager Lockfile Discipline (`anipulse-web`)**:
   - `anipulse-web` uses `pnpm` (`pnpm-lock.yaml`, enforced by `pnpm install --frozen-lockfile` in `ci.yml` and `docker-publish.yml`). Always install Playwright / dev packages with `pnpm add -D ...` — never generate a competing `package-lock.json`.
   - Keep `e2e/`, `playwright.config.ts`, `playwright-report/`, `test-results/`, and `qa-report/` excluded from `.dockerignore` and test artifacts ignored in `.gitignore` & `eslint.config.mjs`.
2. **Isolated Local Gateway Sandbox (Zero Prod Pollution)**:
   - Never run stateful/mutating E2E tests (registration, login/logout, Plus appearance, family profiles, moments, Watch Party, history deletion, comments, bug reports) against production `anipulsetv.ru`.
   - Always launch `anime-app/server/gateway.js` on a local port (`ANIPULSE_PORT=8099`, `ANIPULSE_DEV_CORS=1`, `ANIPULSE_SYNC_WRITE_DELAY_MS=0`) with `ANIPULSE_DATA_DIR` inside `os.tmpdir()` (strictly outside Git). Use `QA_OFFLINE=1` for strict offline runs (`node scripts/q1-verify.mjs --all-server`). `qa-sandbox-gateway.mjs` proxies `/_next/image` via RAM cache (handling Windows TUN VPN FakeIP `198.18.0.x` without weakening production `next.config.ts`), streams SSE for Watch Party, rotates virtual `X-Forwarded-For` via `/__qa/next-client`, and Playwright enforces loopback-only requests (opt-in Metrika sends zero requests to `mc.yandex.ru` before consent).
   - Ephemeral test fixture passwords `>= 12` chars must either be generated at runtime or carry `// gitleaks:allow` so `.githooks/pre-commit` and CI Gitleaks stay green.
3. **5-Viewport Web Layout Matrix & Invariants**:
   - Verify across `360x800` (Chromium touch), `390x844` (WebKit/Safari touch), `768x1024`, `1280x860`, and `1920x1080` in Dark, Light, and OLED themes.
   - Enforce automatic invariants: `scrollWidth <= innerWidth + 1`, zero `pageerror`/`console.error`/hydration warnings, zero unexpected `/alapi/*` `4xx`/`5xx`, zero broken viewport-visible images (`naturalWidth === 0`), zero clipped/overlapping navigation or player toolbar controls, zero native `<select>`, zero hardcoded `anipulsetv.ru/alapi/` requests.
4. **Live Read-Only Canary (`qa-canary.mjs`)**:
   - Для рабочего сайта и зеркала запускай `node scripts/qa-canary.mjs --read-only`. Проверяй статус страницы, номер серии, плейлист, качество контрольного примера и предупреждения. ТВ-код проверяй в локальной песочнице через Playwright. Успех на устройстве подтверждай отдельно от проверки плейлиста. Для сверки свежести отчёта см. [план](../../../docs/STABILIZATION.md).
5. **Sequential Windows Execution**:
   - Run `preflight.ps1 -RunSecurity -RunTests`, Playwright, Gradle builds, and BlueStacks automated Phone (`720x1520`) / Tablet (`1920x1080`) walkthroughs strictly **sequentially** (stopping Gradle daemon via `.\gradlew.bat --stop` and resetting BlueStacks `wm size/density` in `finally`).
