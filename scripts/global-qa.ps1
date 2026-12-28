<#
.SYNOPSIS
  Единая точка запуска глобального QA-конвейера AniPulse (Сайт + Android + Шлюз + Канарейка).

.DESCRIPTION
  Строго последовательно (с защитой виртуальной памяти Windows и остановкой демона Gradle):
    1. Preflight + Security + Unit-тесты (Gateway, AnimuPuls_TG, Web lint/tsc, Android JUnit).
    2. Живая read-only канарейка видеопотоков, расписания МСК и RU/NL зеркала (qa-canary.mjs).
    3. Сайт: production build (`pnpm run build`) + Playwright E2E и аудит вёрстки на 5 экранах × 3 темы
       в изолированной локальной песочнице (`qa-sandbox-gateway.mjs`).
    4. Android (BlueStacks): при `-BuildApk` собирает directDebug, останавливает Gradle-демон,
       прогоняет `android_qa_runner.py` по Смартфону (720x1520) и Планшету (1920x1080) + logcat.
       При `-TvSerial <ip:port>` дополнительно запускает безопасный D-pad проход на физическом Android TV.
    5. Собирает сводный HTML-отчёт с галереей скриншотов в `anime-app/qa-report/index.html`.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\global-qa.ps1
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\global-qa.ps1 -BuildApk
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\global-qa.ps1 -SkipWeb -TvSerial 192.168.1.50:37891
#>
param(
  [switch]$SkipUnit,
  [switch]$SkipCanary,
  [switch]$SkipWeb,
  [switch]$SkipAndroid,
  [switch]$BuildApk,
  [string]$TvSerial = "",
  [string]$RootDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
)

$ErrorActionPreference = "Stop"
if ($SkipUnit -and $SkipCanary -and $SkipWeb -and $SkipAndroid -and -not $TvSerial) {
  Write-Host "Нет выбранных проверок. Предыдущий отчёт не изменён."
  exit 2
}
$startedUtc = [DateTime]::UtcNow
$AppRepo = Join-Path $RootDir "anime-app"
$WebRepo = Join-Path $RootDir "anipulse-web"
$ReportDir = Join-Path $AppRepo "qa-report"
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null

$Summary = [System.Collections.ArrayList]::new()
$GlobalFails = 0

function Add-Phase([string]$Name, [int]$ExitCode, [string]$Detail) {
  $status = if ($ExitCode -eq 0) { "PASS" } else { "FAIL" }
  if ($ExitCode -ne 0) { $script:GlobalFails++ }
  [void]$script:Summary.Add([pscustomobject]@{
    Name   = $Name
    Status = $status
    Detail = $Detail
  })
  $color = if ($ExitCode -eq 0) { "Green" } else { "Red" }
  Write-Host "[$status] $Name — $Detail" -ForegroundColor $color
}

# === Шаг 1. Preflight + Security + Unit-тесты ===
if (-not $SkipUnit) {
  Write-Host "`n=== Слой 1: Preflight, Security и Unit-тесты ===" -ForegroundColor Cyan
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $AppRepo "scripts\preflight.ps1") -RootDir $RootDir -RunSecurity -RunTests
  Add-Phase "Слой 1: Preflight + Security + Unit" $LASTEXITCODE "Gateway + TG/VK + Web check + Android JUnit"
}

# === Шаг 2. Живая read-only канарейка ===
if (-not $SkipCanary) {
  Write-Host "`n=== Слой 2: Живая read-only канарейка (RU + NL :8443 + видео) ===" -ForegroundColor Cyan
  $canaryJson = Join-Path $ReportDir "canary.json"
  Push-Location $AppRepo
  & node scripts\qa-canary.mjs --read-only --json $canaryJson
  $code = $LASTEXITCODE
  Pop-Location
  Add-Phase "Слой 2: Живая канарейка потоков и зеркала" $code "Отчёт: canary.json"
}

# === Шаг 3. Web Playwright (5 экранов × 3 темы в локальной песочнице) ===
if (-not $SkipWeb) {
  Write-Host "`n=== Слой 3: Web Playwright (5 экранов × 3 темы + E2E) ===" -ForegroundColor Cyan
  Push-Location $WebRepo
  & pnpm.cmd run build
  $buildCode = $LASTEXITCODE
  if ($buildCode -ne 0) {
    Pop-Location
    Add-Phase "Слой 3: Web Playwright" $buildCode "Ошибка pnpm run build"
  } else {
    & pnpm.cmd run test:regression
    $regressionCode = $LASTEXITCODE
    Add-Phase "Слой 3: Регрессии веба" $regressionCode "Проверка кеша и восстановления каталога"
    $playwrightStart = [DateTime]::UtcNow
    & pnpm.cmd run test:e2e
    $e2eCode = $LASTEXITCODE
    Pop-Location
    # Копируем свежие результаты и скриншоты сайта в единый qa-report
    $webJson = Join-Path $WebRepo "qa-report\web-results.json"
    if ((Test-Path $webJson) -and (Get-Item $webJson).LastWriteTimeUtc -ge $playwrightStart) {
      Copy-Item -Force $webJson (Join-Path $ReportDir "web-results.json")
      $stats = (Get-Content $webJson -Raw -Encoding UTF8 | ConvertFrom-Json).stats
      if (-not $stats -or $stats.expected -lt 1 -or $stats.unexpected -ne 0) { $e2eCode = 1 }
    } else {
      Write-Host "Отсутствует свежий JSON Playwright"
      $e2eCode = 1
    }
    $webShots = Join-Path $WebRepo "qa-report\web-screenshots"
    if (Test-Path $webShots) {
      $dstShots = Join-Path $ReportDir "web-screenshots"
      Get-ChildItem -LiteralPath $webShots -Recurse -File -Filter "*.png" |
        Where-Object { $_.LastWriteTimeUtc -ge $playwrightStart } |
        ForEach-Object {
          $dest = Join-Path $dstShots ($_.FullName.Substring($webShots.Length + 1))
          New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
          Copy-Item -LiteralPath $_.FullName -Destination $dest -Force
        }
    }
    Add-Phase "Слой 3: Web Playwright (5 экранов)" $e2eCode "Отчёт: anipulse-web/playwright-report"
  }
}

# === Шаг 4. Android BlueStacks (Phone + Tablet) и опционально TV ===
if (-not $SkipAndroid) {
  Write-Host "`n=== Слой 4: Android QA (BlueStacks Phone + Tablet) ===" -ForegroundColor Cyan
  $apkPath = ""
  if ($BuildApk) {
    Push-Location $AppRepo
    try {
      & .\gradlew.bat assembleDirectDebug --no-daemon --max-workers=1
      $gCode = $LASTEXITCODE
    } finally {
      & .\gradlew.bat --stop | Out-Null
      Pop-Location
    }
    if ($gCode -ne 0) {
      Add-Phase "Слой 4: Сборка DirectDebug APK" $gCode "Ошибка Gradle"
      exit 1
    }
  }
  $foundApk = Get-ChildItem -Path (Join-Path $AppRepo "app\build\outputs\apk\direct\debug") -Filter "*.apk" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($foundApk) { $apkPath = $foundApk.FullName }
  if ($BuildApk -and -not $foundApk) { throw "Собранный APK не найден" }

  $os = Get-CimInstance Win32_OperatingSystem
  $freeVirtMB = [math]::Round($os.FreeVirtualMemory / 1024)
  $bsRunning = [bool](Get-Process -Name "HD-Player" -ErrorAction SilentlyContinue)
  if (-not $bsRunning) {
    Write-Host "  [WARN] BlueStacks (HD-Player) не запущен. Перед прогоном запустите Pie64 (Start-Process 'C:\Program Files\BlueStacks_nxt\HD-Player.exe' -ArgumentList '--instance','Pie64' -Wait) и убедитесь, что ADB включён на 127.0.0.1:5555." -ForegroundColor Yellow
  }
  if ($freeVirtMB -lt 4500 -and -not $bsRunning) {
    Write-Host "  [WARN] Мало виртуальной памяти ($freeVirtMB МБ < 4500 МБ) для старта BlueStacks." -ForegroundColor Yellow
  }

  $pyArgs = @((Join-Path $AppRepo "scripts\android_qa_runner.py"), "--mode", "bluestacks", "--out", $ReportDir)
  if ($apkPath) { $pyArgs += @("--apk", $apkPath) }
  & python @pyArgs
  Add-Phase "Слой 4: Android BlueStacks (Phone + Tablet)" $LASTEXITCODE "Отчёт: android-results.json"
}

if ($TvSerial) {
  Write-Host "`n=== Слой 4Б: Физический Android TV ($TvSerial) ===" -ForegroundColor Cyan
  & python (Join-Path $AppRepo "scripts\android_qa_runner.py") --mode tv --serial $TvSerial --out $ReportDir
  Add-Phase "Слой 4Б: Android TV D-pad ($TvSerial)" $LASTEXITCODE "Безопасный D-pad проход + logcat"
}

# Включаем только артефакты текущего запуска. Скриншот сам по себе не подтверждает тест.
$links = foreach ($artifact in @("canary.json", "web-results.json", "android-results.json")) {
  $item = Get-Item -LiteralPath (Join-Path $ReportDir $artifact) -ErrorAction SilentlyContinue
  if ($item -and $item.LastWriteTimeUtc -ge $startedUtc) { "<a href='$artifact'>$artifact</a>" }
}

$htmlLines = [System.Collections.Generic.List[string]]::new()
$htmlLines.Add('<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>AniPulse Global QA Report</title>')
$htmlLines.Add('<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0b0c10;color:#e5e7eb;margin:0;padding:24px}h1,h2{color:#fff}a{color:#f472b6}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #262936;padding:10px 12px;text-align:left}th{background:#151822}.PASS{color:#34d399;font-weight:700}.FAIL{color:#f87171;font-weight:700}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px;margin-top:16px}.card{background:#141720;border:1px solid #262936;border-radius:12px;overflow:hidden}.card img{width:100%;height:auto;display:block;background:#000}.card div{padding:8px 10px;font-size:12px;color:#9ca3af}</style></head><body>')
$htmlLines.Add("<h1>AniPulse Global QA Report</h1><p>$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') &middot; $($links -join ' &middot; ')</p>")
$htmlLines.Add('<table><thead><tr><th>Слой</th><th>Статус</th><th>Детали</th></tr></thead><tbody>')
foreach ($row in $Summary) {
  $safeName = [System.Net.WebUtility]::HtmlEncode([string]$row.Name)
  $safeStatus = [System.Net.WebUtility]::HtmlEncode([string]$row.Status)
  $safeDetail = [System.Net.WebUtility]::HtmlEncode([string]$row.Detail)
  $htmlLines.Add("<tr><td>$safeName</td><td class='$safeStatus'>$safeStatus</td><td>$safeDetail</td></tr>")
}
$htmlLines.Add('</tbody></table>')

$allPngs = Get-ChildItem -Path $ReportDir -Recurse -Filter "*.png" -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTimeUtc -ge $startedUtc } | Sort-Object FullName
if ($allPngs) {
  $htmlLines.Add("<h2>Галерея скриншотов ($($allPngs.Count) шт.)</h2><div class='grid'>")
  foreach ($img in $allPngs) {
    $rel = $img.FullName.Substring($ReportDir.Length + 1).Replace('\', '/')
    $htmlLines.Add("<div class='card'><a href='$rel' target='_blank'><img src='$rel' loading='lazy' alt='$rel'></a><div>$rel</div></div>")
  }
  $htmlLines.Add('</div>')
}
$htmlLines.Add('</body></html>')
$indexHtml = Join-Path $ReportDir "index.html"
[System.IO.File]::WriteAllText($indexHtml, ($htmlLines -join "`n"), [System.Text.Encoding]::UTF8)

Write-Host "`nЕдиный отчёт сохранён: $indexHtml" -ForegroundColor Cyan
Write-Host "Итого проваленных слоёв: $GlobalFails" -ForegroundColor $(if ($GlobalFails -eq 0) { "Green" } else { "Red" })
if ($GlobalFails -gt 0) { exit 1 }
exit 0
