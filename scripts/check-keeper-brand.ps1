<#
.SYNOPSIS
  Аудитор чистоты миграции на единый срочный статус «Хранитель» во всех 3 репозиториях AniPulse.

.DESCRIPTION
  Сканирует пользовательские и серверные файлы (кроме истории изменений, документации,
  артефактов сборки и зависимостей) на остаточные упоминания:
    - PULSE+
    - AniPulse Plus
    - Старший Хранитель
    - кабинет* Plus / Подключить Plus / Продлить Plus / статусом Plus / Подробнее о Plus / Авто-пуши Plus
    - tab=plus / tab=patron / Несгораем
    - patronPermanent = true (в серверном JS)

  Без флага -Strict работает в отчётном режиме (код выхода 0) для замера базы до миграции.
  С флагом -Strict завершается кодом 1 при наличии хотя бы одного остаточного вхождения.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\check-keeper-brand.ps1
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\check-keeper-brand.ps1 -Strict
#>
param(
  [switch]$Strict,
  [string]$RootDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
)

$ErrorActionPreference = "Stop"

$AppRepo = Join-Path $RootDir "anime-app"
$WebRepo = Join-Path $RootDir "anipulse-web"
$TgRepo  = Join-Path $RootDir "AnimuPuls_TG"

$ExcludePathRegex = '[\\/](node_modules|\.next|build|out|\.venv|__pycache__|qa-report|docs|\.agents|\.git)[\\/]'
$TextPattern = 'PULSE\+|AniPulse Plus|Старший Хранитель|кабинет[а-я]* Plus|Подключить Plus|Продлить Plus|статусом Plus|Подробнее о Plus|Авто-пуши Plus|tab=plus|tab=patron|Несгораем'
$ServerPattern = "$TextPattern|patronPermanent\s*=\s*true"

$targets = @()

# 1. anime-app/server боевые модули
foreach ($name in @('donate.js', 'gateway.js', 'watch-party.js', 'wave3.js')) {
  $p = Join-Path $AppRepo "server\$name"
  if (Test-Path $p) {
    $targets += @{ Repo = 'anime-app/server'; Path = $p; Pattern = $ServerPattern }
  }
}

# 2. anime-app/app Kotlin-код
$appSrc = Join-Path $AppRepo "app\src\main\java"
if (Test-Path $appSrc) {
  Get-ChildItem -Path $appSrc -Recurse -File -Filter '*.kt' |
    Where-Object { $_.FullName -notmatch $ExcludePathRegex } |
    ForEach-Object {
      $targets += @{ Repo = 'anime-app/app'; Path = $_.FullName; Pattern = $TextPattern }
    }
}

# 3. anipulse-web/src (кроме исторического src/app/changelog/page.tsx)
$webSrc = Join-Path $WebRepo "src"
if (Test-Path $webSrc) {
  Get-ChildItem -Path $webSrc -Recurse -File -Include '*.ts','*.tsx' |
    Where-Object {
      $_.FullName -notmatch $ExcludePathRegex -and
      $_.FullName -notmatch '[\\/]src[\\/]app[\\/]changelog[\\/]page\.tsx$'
    } |
    ForEach-Object {
      $targets += @{ Repo = 'anipulse-web/src'; Path = $_.FullName; Pattern = $TextPattern }
    }
}

# 4. AnimuPuls_TG (bot, vk_bot, shorts) Python-код
foreach ($sub in @('bot', 'vk_bot', 'shorts')) {
  $tgDir = Join-Path $TgRepo $sub
  if (Test-Path $tgDir) {
    Get-ChildItem -Path $tgDir -Recurse -File -Filter '*.py' |
      Where-Object { $_.FullName -notmatch $ExcludePathRegex } |
      ForEach-Object {
        $targets += @{ Repo = 'AnimuPuls_TG'; Path = $_.FullName; Pattern = $TextPattern }
      }
  }
}

# 5. Юридические HTML Яндекс ТВ и веб-манифест
$ytvDir = Join-Path $AppRepo "store-assets\yandex-tv"
if (Test-Path $ytvDir) {
  Get-ChildItem -Path $ytvDir -File -Filter '*.html' | ForEach-Object {
    $targets += @{ Repo = 'anime-app/store'; Path = $_.FullName; Pattern = $TextPattern }
  }
}
$webManifest = Join-Path $WebRepo "public\manifest.json"
if (Test-Path $webManifest) {
  $targets += @{ Repo = 'anipulse-web/src'; Path = $webManifest; Pattern = $TextPattern }
}

$totalHits = 0
$totalFiles = 0
$byRepo = [ordered]@{
  'anime-app/server' = @{ Files = 0; Hits = 0 }
  'anime-app/app'    = @{ Files = 0; Hits = 0 }
  'anime-app/store'  = @{ Files = 0; Hits = 0 }
  'anipulse-web/src' = @{ Files = 0; Hits = 0 }
  'AnimuPuls_TG'     = @{ Files = 0; Hits = 0 }
}

$fileRows = @()

foreach ($t in $targets) {
  $hits = @(Select-String -LiteralPath $t.Path -Pattern $t.Pattern -AllMatches)
  if ($hits.Count -gt 0) {
    $matchCount = 0
    foreach ($h in $hits) { $matchCount += $h.Matches.Count }
    $rel = $t.Path.Substring($RootDir.Length + 1)
    $totalFiles++
    $totalHits += $matchCount
    $byRepo[$t.Repo].Files++
    $byRepo[$t.Repo].Hits += $matchCount
    $fileRows += [PSCustomObject]@{
      Repo  = $t.Repo
      Hits  = $matchCount
      Lines = $hits.Count
      File  = $rel
    }
  }
}

Write-Host "`n=== Аудит бренда единого «Хранителя» ===" -ForegroundColor Cyan
Write-Host ("Паттерн UI/бота: {0}" -f $TextPattern)
Write-Host ("Паттерн сервера: {0}" -f $ServerPattern)

if ($fileRows.Count -gt 0) {
  $fileRows | Sort-Object Repo, @{ Expression = 'Hits'; Descending = $true }, File | Format-Table -AutoSize
}

Write-Host "Сводка по слоям:" -ForegroundColor Cyan
foreach ($repoKey in $byRepo.Keys) {
  $st = $byRepo[$repoKey]
  Write-Host ("  - {0,-18} файлов: {1,2}, вхождений: {2,3}" -f $repoKey, $st.Files, $st.Hits)
}

Write-Host ("Итого: файлов {0}, остаточных вхождений {1}" -f $totalFiles, $totalHits) -ForegroundColor $(if ($totalHits -eq 0) { 'Green' } else { 'Yellow' })

if ($Strict -and $totalHits -gt 0) {
  Write-Host "[FAIL] Режим -Strict: найдены остаточные вхождения старой схемы Plus/Хранитель." -ForegroundColor Red
  exit 1
}

if ($Strict -and $totalHits -eq 0) {
  Write-Host "[OK]   Остаточных вхождений старой схемы не найдено." -ForegroundColor Green
}

exit 0
