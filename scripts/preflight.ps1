<#
.SYNOPSIS
  Предполётная проверка экосистемы AniPulse (anipulse-web, anime-app, AnimuPuls_TG).

.DESCRIPTION
  Проверяет:
    1. Свободную оперативную и виртуальную (commit) память Windows и тяжёлые фоновые процессы.
    2. Состояние git (чистота, расхождение с origin), активный core.hooksPath=.githooks,
       отсутствие конкурирующего package-lock.json в anipulse-web и LF-окончания
       всех хуков, shell-скриптов и systemd-юнитов во всех 3 репозиториях.
    3. Наличие профильных скиллов экосистемы (.agents/skills/*/SKILL.md).
    4. Синхронизацию версий между app/build.gradle.kts, server/app-version.json,
       server/deploy/app-version.json, server/package.json и anipulse-web/src/lib/app-meta.ts.
    5. (По флагу -RunTests) Строго последовательный прогон автотестов и проверок:
       Gateway (node:test) + синтаксис QA-скриптов -> AnimuPuls_TG (pytest + strict UX/VK) ->
       Web (pnpm run check) -> Android (JUnit + stop daemon).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\preflight.ps1 -RunTests
#>
param(
  [switch]$RunTests,
  [switch]$RunSecurity,
  [switch]$RunAuditBaseline,
  [switch]$StopDaemons,
  [string]$RootDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
)

$ErrorActionPreference = "Stop"
$script:Fails = 0
$script:Warns = 0
$gradleFlags = @()
if ($env:QA_OFFLINE -eq '1') { $gradleFlags = @('--offline') }

function Write-Ok([string]$Msg)   { Write-Host "  [OK]   $Msg" -ForegroundColor Green }
function Write-Warn([string]$Msg) { $script:Warns++; Write-Host "  [WARN] $Msg" -ForegroundColor Yellow }
function Write-Fail([string]$Msg) { $script:Fails++; Write-Host "  [FAIL] $Msg" -ForegroundColor Red }

$WebRepo = Join-Path $RootDir "anipulse-web"
$AppRepo = Join-Path $RootDir "anime-app"
$TgRepo  = Join-Path $RootDir "AnimuPuls_TG"

Write-Host "`n=== 1. Память ОС и фоновые процессы ===" -ForegroundColor Cyan
$os = Get-CimInstance Win32_OperatingSystem
$freePhysMB = [math]::Round($os.FreePhysicalMemory / 1024)
$freeVirtMB = [math]::Round($os.FreeVirtualMemory / 1024)
$totalVirtMB = [math]::Round($os.TotalVirtualMemorySize / 1024)

if ($freeVirtMB -lt 3500) {
  Write-Warn "Мало свободной виртуальной памяти (commit): $freeVirtMB МБ из $totalVirtMB МБ (физ. свободно $freePhysMB МБ). Возможна ошибка 1455 при параллельном запуске Gradle / Next.js / BlueStacks."
} else {
  Write-Ok "Память Windows: виртуальная свободно $freeVirtMB / $totalVirtMB МБ, физическая свободно $freePhysMB МБ"
}

if ($StopDaemons -and (Test-Path (Join-Path $AppRepo "gradlew.bat"))) {
  Push-Location $AppRepo
  try { & .\gradlew.bat @gradleFlags --stop | Out-Null } finally { Pop-Location }
  Write-Ok "Демоны Gradle остановлены (-StopDaemons)"
}

$heavyProcs = Get-Process -Name "java","HD-Player","node","adb" -ErrorAction SilentlyContinue |
  Group-Object ProcessName |
  ForEach-Object {
    $ram = [math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
    "$($_.Name) ($($_.Count) шт., $ram МБ)"
  }
if ($heavyProcs) {
  Write-Host "  [INFO] Активные процессы: $($heavyProcs -join ', ')"
}

Write-Host "`n=== 2. Репозитории и Git-хуки ===" -ForegroundColor Cyan
foreach ($entry in @(
  @{ Name = "anipulse-web"; Path = $WebRepo },
  @{ Name = "anime-app";    Path = $AppRepo },
  @{ Name = "AnimuPuls_TG"; Path = $TgRepo }
)) {
  $p = $entry.Path
  $n = $entry.Name
  if (-not (Test-Path $p)) {
    Write-Fail "$n не найден по пути $p"
    continue
  }
  $statusLines = @(git -C $p status -sb)
  if ($LASTEXITCODE -ne 0 -or $statusLines.Count -eq 0) {
    Write-Fail "${n}: git status завершился с ошибкой"
    continue
  }
  $headLine = $statusLines[0]
  $dirtyCount = $statusLines.Count - 1
  if ($dirtyCount -eq 0) {
    if ($headLine -match '\[(ahead|behind)') {
      Write-Warn "${n}: чисто локально, но ветка расходится с origin ($headLine)"
    } else {
      Write-Ok "${n}: чисто ($headLine)"
    }
  } else {
    Write-Warn "${n}: незакоммиченных путей: $dirtyCount ($headLine)"
  }

  if ($n -eq "anipulse-web") {
    $badNpmLock = Join-Path $p "package-lock.json"
    if (Test-Path $badNpmLock) {
      Write-Fail "anipulse-web: обнаружен конкурирующий package-lock.json (используется строго pnpm и pnpm-lock.yaml)"
    } elseif (-not (Test-Path (Join-Path $p "pnpm-lock.yaml"))) {
      Write-Fail "anipulse-web: отсутствует pnpm-lock.yaml"
    } else {
      Write-Ok "anipulse-web: дисциплина pnpm-lock.yaml соблюдена (package-lock.json отсутствует)"
    }
  }

  $hooksPath = (git -C $p config --get core.hooksPath 2>$null)
  $hookFile = Join-Path $p ".githooks\pre-commit"
  if ($hooksPath -ne ".githooks") {
    Write-Fail "${n}: git core.hooksPath='$hooksPath' (ожидается '.githooks'). Выполните: git -C `"$p`" config core.hooksPath .githooks"
  } elseif (-not (Test-Path $hookFile)) {
    Write-Fail "${n}: отсутствует файл $hookFile"
  } else {
    $lfTargets = @($hookFile)
    if ($n -eq "anime-app") {
      $lfTargets += @(Get-ChildItem -Path (Join-Path $p "server\deploy") -Include "*.sh","*.conf","*.service","*.timer","*.local","*Caddyfile*" -Recurse -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    } elseif ($n -eq "AnimuPuls_TG") {
      $lfTargets += @(Get-ChildItem -Path (Join-Path $p "deploy") -Include "*.sh","*.service","*.timer" -Recurse -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    }
    $crlfFiles = @()
    foreach ($f in $lfTargets) {
      if ([System.IO.File]::ReadAllBytes($f) -contains 13) {
        $crlfFiles += ($f.Substring($p.Length + 1))
      }
    }
    if ($crlfFiles.Count -gt 0) {
      Write-Fail "${n}: обнаружены CRLF (\r) в Linux-файлах: $($crlfFiles -join ', ')"
    } else {
      Write-Ok "${n}: core.hooksPath=.githooks и LF проверены ($($lfTargets.Count) ф.)"
    }
  }
}

Write-Host "`n=== 3. Профильные скиллы экосистемы ===" -ForegroundColor Cyan
$skillPaths = @(
  (Join-Path $WebRepo ".agents\skills\anipulse-parity\SKILL.md"),
  (Join-Path $AppRepo ".agents\skills\anipulse-qa-devices\SKILL.md"),
  (Join-Path $AppRepo ".agents\skills\anipulse-release-deploy\SKILL.md"),
  (Join-Path $AppRepo ".agents\skills\anipulse-security\SKILL.md"),
  (Join-Path $AppRepo ".agents\skills\anipulse-full-audit\SKILL.md"),
  (Join-Path $AppRepo ".agents\skills\anipulse-stabilization\SKILL.md"),
  (Join-Path $TgRepo  ".agents\skills\anipulse-tg-ops\SKILL.md")
)
$missingSkills = @($skillPaths | Where-Object { -not (Test-Path $_) })
if ($missingSkills.Count -gt 0) {
  Write-Fail "Отсутствуют скиллы: $($missingSkills -join ', ')"
} else {
  Write-Ok "Профильные скиллы экосистемы на месте ($($skillPaths.Count))"
}

Write-Host "`n=== 4. Синхронизация версий релиза ===" -ForegroundColor Cyan
$gradlePath  = Join-Path $AppRepo "app\build.gradle.kts"
$srvVerPath  = Join-Path $AppRepo "server\app-version.json"
$depVerPath  = Join-Path $AppRepo "server\deploy\app-version.json"
$srvPkgPath  = Join-Path $AppRepo "server\package.json"
$webMetaPath = Join-Path $WebRepo "src\lib\app-meta.ts"

$gradleText = [System.IO.File]::ReadAllText($gradlePath)
$gradleCode = if ($gradleText -match 'versionCode\s*=\s*(\d+)') { [int]$Matches[1] } else { -1 }
$gradleName = if ($gradleText -match 'versionName\s*=\s*"([^"]+)"') { $Matches[1] } else { "" }

$srvVer = Get-Content $srvVerPath -Raw | ConvertFrom-Json
$depVer = Get-Content $depVerPath -Raw | ConvertFrom-Json
$srvPkg = Get-Content $srvPkgPath -Raw | ConvertFrom-Json

$webMetaText = [System.IO.File]::ReadAllText($webMetaPath)
$webVerName = if ($webMetaText -match 'APP_VERSION\s*=\s*"([^"]+)"') { $Matches[1] } else { "" }

if (
  ($gradleCode -gt 0) -and
  ($gradleCode -eq [int]$srvVer.versionCode) -and
  ($gradleCode -eq [int]$depVer.versionCode) -and
  ($gradleName -eq $srvVer.versionName) -and
  ($gradleName -eq $depVer.versionName) -and
  ($gradleName -eq $srvPkg.version) -and
  ($gradleName -eq $webVerName)
) {
  Write-Ok "Версия синхронизирована во всех 5 манифестах: $gradleName (versionCode=$gradleCode)"
} else {
  Write-Fail ("Рассинхрон версий: build.gradle.kts={0}({1}), server/app-version.json={2}({3}), deploy/app-version.json={4}({5}), server/package.json={6}, app-meta.ts={7}" -f `
    $gradleName, $gradleCode, $srvVer.versionName, $srvVer.versionCode, $depVer.versionName, $depVer.versionCode, $srvPkg.version, $webVerName)
}

if ($RunSecurity) {
  $secScript = Join-Path $PSScriptRoot "security-check.ps1"
  & powershell -ExecutionPolicy Bypass -File $secScript -Strict -RootDir $RootDir
  if ($LASTEXITCODE -ne 0) {
    Write-Fail "Охранная проверка безопасности (security-check.ps1 -Strict) обнаружила ошибки"
  }
  $keeperScript = Join-Path $PSScriptRoot "check-keeper-brand.ps1"
  if (Test-Path $keeperScript) {
    & powershell -ExecutionPolicy Bypass -File $keeperScript -Strict -RootDir $RootDir
    if ($LASTEXITCODE -ne 0) {
      Write-Fail "Проверка бренда единого «Хранителя» (check-keeper-brand.ps1 -Strict) обнаружила остаточные вхождения"
    }
  }
}

if ($RunAuditBaseline) {
  $auditScript = Join-Path $PSScriptRoot "audit-baseline.ps1"
  if (-not (Test-Path $auditScript)) {
    Write-Fail "Отсутствует обязательный audit-baseline.ps1"
  } else {
    & powershell -ExecutionPolicy Bypass -File $auditScript -RootDir $RootDir
    if ($LASTEXITCODE -ne 0) {
      Write-Fail "Базовая проверка аудита (audit-baseline.ps1) обнаружила критичные расхождения"
    }
  }
}

if ($RunTests) {
  Write-Host "`n=== 5. Последовательный прогон проверок (-RunTests) ===" -ForegroundColor Cyan

  # 4.1 API-шлюз (Node.js)
  Push-Location $AppRepo
  try {
    Get-ChildItem -Path "server\*.js" -File | ForEach-Object {
      & node --check $_.FullName
      if ($LASTEXITCODE -ne 0) { throw "Ошибка синтаксиса в $($_.Name)" }
    }
    foreach ($qaJs in @(
      (Join-Path $AppRepo "scripts\qa-sandbox-gateway.mjs"),
      (Join-Path $AppRepo "scripts\qa-canary.mjs"),
      (Join-Path $AppRepo "scripts\qa-video.mjs"),
      (Join-Path $WebRepo "scripts\qa-playwright.mjs"),
      (Join-Path $WebRepo "scripts\qa-web-launcher.mjs")
    )) {
      if (-not (Test-Path $qaJs)) { throw "Отсутствует QA-скрипт $qaJs" }
      & node --check $qaJs
      if ($LASTEXITCODE -ne 0) { throw "Ошибка синтаксиса в QA-скрипте $qaJs" }
    }
    $qaPy = Join-Path $AppRepo "scripts\android_qa_runner.py"
    if (-not (Test-Path $qaPy)) { throw "Отсутствует android_qa_runner.py" }
    & python -m py_compile $qaPy
    if ($LASTEXITCODE -ne 0) { throw "Ошибка синтаксиса Python в $qaPy" }
    & node scripts/q2-restore-drill.mjs --all-server
    if ($LASTEXITCODE -ne 0) { Write-Fail "Тесты API-шлюза завершились с ошибкой" }
    else { Write-Ok "API-шлюз и QA-скрипты: синтаксис и node:test пройдены" }
  } catch {
    Write-Fail "API-шлюз: $($_.Exception.Message)"
  } finally {
    Pop-Location
  }

  # 4.2 Telegram-бот и Shorts (pytest offline)
  $tgPython = Join-Path $TgRepo ".venv\Scripts\python.exe"
  if (Test-Path $tgPython) {
    Push-Location $TgRepo
    try {
      $tgCompile = @("bot", "parsers", "shorts", "scripts", "tests")
      if (Test-Path "vk_bot") { $tgCompile += "vk_bot" }
      & $tgPython -m compileall -q @tgCompile
      if ($LASTEXITCODE -ne 0) { throw "compileall вернул $LASTEXITCODE" }
      $originalPythonPath = $env:PYTHONPATH
      try {
        $env:PYTHONPATH = (@((Join-Path $AppRepo 'scripts\q1-python'), $originalPythonPath) |
          Where-Object { $_ }) -join [IO.Path]::PathSeparator
        & $tgPython -m pytest -p q1_pytest_counts tests -m "not network" -q
        $pytestExit = $LASTEXITCODE
      } finally {
        $env:PYTHONPATH = $originalPythonPath
      }
      if ($pytestExit -ne 0) {
        Write-Fail "AnimuPuls_TG: pytest завершился с ошибкой"
      } else {
        & $tgPython scripts\local_bot_check.py --strict-ux
        if ($LASTEXITCODE -ne 0) { Write-Fail "AnimuPuls_TG: local_bot_check.py --strict-ux завершился с ошибкой" }
        else {
          & $tgPython scripts\local_vk_check.py --strict-vk
          if ($LASTEXITCODE -ne 0) { Write-Fail "AnimuPuls_TG: local_vk_check.py завершился с ошибкой" }
          else { Write-Ok "AnimuPuls_TG: compileall, pytest, TG и VK офлайн-симуляторы пройдены" }
        }
      }
    } catch {
      Write-Fail "AnimuPuls_TG: $($_.Exception.Message)"
    } finally {
      Pop-Location
    }
  } else {
    Write-Fail "AnimuPuls_TG: нет виртуального окружения, обязательный pytest не выполнен"
  }

  # 4.3 Веб-клиент (pnpm run check: eslint --max-warnings=0 + tsc --noEmit)
  Push-Location $WebRepo
  try {
    & pnpm.cmd run check
    if ($LASTEXITCODE -ne 0) { Write-Fail "anipulse-web: pnpm run check завершился с ошибкой" }
    else { Write-Ok "anipulse-web: pnpm run check (eslint --max-warnings=0 и tsc --noEmit) пройден" }
  } finally {
    Pop-Location
  }

  # 4.4 Android / Android TV (unit-тесты direct + rustore последовательно + остановка демона)
  Push-Location $AppRepo
  try {
    & .\gradlew.bat @gradleFlags --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" testDirectDebugUnitTest
    if ($LASTEXITCODE -ne 0) {
      Write-Fail "anime-app: testDirectDebugUnitTest завершился с ошибкой"
    } else {
      & .\gradlew.bat @gradleFlags --max-workers=1 "-Dkotlin.daemon.jvm.options=-Xmx2048m" testRustoreDebugUnitTest
      if ($LASTEXITCODE -ne 0) { Write-Fail "anime-app: testRustoreDebugUnitTest завершился с ошибкой" }
      else { Write-Ok "anime-app: модульные тесты DirectDebug и RustoreDebug пройдены" }
    }
  } finally {
    try {
      & .\gradlew.bat @gradleFlags --stop | Out-Null
      if ($LASTEXITCODE -ne 0) { Write-Fail "Не удалось остановить Gradle" }
    } finally { Pop-Location }
  }
}

Write-Host "`nИтог предполётной проверки: ошибок $($script:Fails), предупреждений $($script:Warns)" -ForegroundColor Cyan
if ($script:Fails -gt 0) { exit 1 }
exit 0
