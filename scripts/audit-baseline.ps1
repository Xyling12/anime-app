<#
.SYNOPSIS
  Read-only замер базовых метрик аудита, контрактов, техдолга и гигиены экосистемы AniPulse.

.DESCRIPTION
  Собирает воспроизводимый снимок состояния всех 3 репозиториев (anipulse-web, anime-app,
  AnimuPuls_TG) без чтения секретов и без вывода инфраструктурных IP:
    1. Карта файлов-монолитов (> MonolithThreshold строк) и объём ручного CSS на сайте.
    2. Предохранитель рефакторинга шлюза: 100% покрытие server/*.js в ReadOnlyPaths
       (anipulse-gateway.security.conf) и в check-deploy-drift.sh.
    3. Детектор техдолга и устаревших артефактов (worktrees, _deprecated_, _probe_,
       cloudtips-banner, неиспользуемые корневые ТВ-скриншоты, мёртвый onest.ttf,
       версии server/package.json, незафиксированные зависимости Python).
    4. Паритет ассетов (avatars, badges), валидация App Links (assetlinks.json) и HTML Яндекс ТВ.
    5. Инвентаризация роутов /alapi/* на шлюзе и сравнение с песочницей QA.
    6. (По флагу -Remote) Read-only проверка DNS SPF/DMARC на anipulsetv.ru и фактических
       размеров JSON-хранилищ на московском VPS (запас масштабируемости vs MemoryMax=512M).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\audit-baseline.ps1
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\audit-baseline.ps1 -Remote -JsonOut e:\project\project\anime-app\qa-report\audit-baseline.json
#>
param(
  [switch]$Remote,
  [switch]$Strict,
  [int]$MonolithThreshold = 600,
  [string]$JsonOut = "",
  [string]$RootDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
)

$ErrorActionPreference = "Stop"

$WebRepo = Join-Path $RootDir "anipulse-web"
$AppRepo = Join-Path $RootDir "anime-app"
$TgRepo  = Join-Path $RootDir "AnimuPuls_TG"

$script:HardFails = 0
$script:Findings  = 0

function Write-Ok([string]$Msg)   { Write-Host "  [OK]   $Msg" -ForegroundColor Green }
function Write-Info([string]$Msg) { Write-Host "  [INFO] $Msg" -ForegroundColor Gray }
function Write-Warn([string]$Msg) { $script:Findings++; Write-Host "  [WARN] $Msg" -ForegroundColor Yellow }
function Write-Fail([string]$Msg) { $script:HardFails++; Write-Host "  [FAIL] $Msg" -ForegroundColor Red }

$report = [ordered]@{
  generatedAt       = (Get-Date).ToString("o")
  monolithThreshold = $MonolithThreshold
  monoliths         = @()
  webManualCssLines = 0
  gatewayCoverage   = [ordered]@{ totalModules = 0; missingReadOnly = @(); missingDrift = @(); missingDeployDoc = @(); missingGatewayRequires = @() }
  hygieneFlags      = @()
  assetParity       = [ordered]@{}
  alapiInventory    = [ordered]@{}
  remote            = [ordered]@{}
}

Write-Host "`n=== 1. Карта файлов-монолитов (> $MonolithThreshold строк) и ручной CSS ===" -ForegroundColor Cyan

$scanRoots = @(
  @{ Repo = "anipulse-web"; Dir = (Join-Path $WebRepo "src"); Exts = @(".ts",".tsx",".css") },
  @{ Repo = "anime-app";    Dir = (Join-Path $AppRepo "server"); Exts = @(".js") },
  @{ Repo = "anime-app";    Dir = (Join-Path $AppRepo "app\src\main\java"); Exts = @(".kt") },
  @{ Repo = "AnimuPuls_TG"; Dir = (Join-Path $TgRepo  "bot"); Exts = @(".py") },
  @{ Repo = "AnimuPuls_TG"; Dir = (Join-Path $TgRepo  "vk_bot"); Exts = @(".py") },
  @{ Repo = "AnimuPuls_TG"; Dir = (Join-Path $TgRepo  "parsers"); Exts = @(".py") },
  @{ Repo = "AnimuPuls_TG"; Dir = (Join-Path $TgRepo  "shorts"); Exts = @(".py") }
)

$monoliths = @()
foreach ($s in $scanRoots) {
  if (-not (Test-Path $s.Dir)) { continue }
  Get-ChildItem -LiteralPath $s.Dir -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object {
      ($_.Extension -in $s.Exts) -and
      ($_.FullName -notmatch '[\\/](node_modules|__pycache__|tests|deploy)[\\/]')
    } | ForEach-Object {
      $lines = (Get-Content -LiteralPath $_.FullName -ErrorAction SilentlyContinue | Measure-Object -Line).Lines
      if ($lines -gt $MonolithThreshold) {
        $repoBase = Join-Path $RootDir $s.Repo
        $rel = $_.FullName.Substring($repoBase.Length + 1) -replace '\\', '/'
        $monoliths += [PSCustomObject]@{
          Repo  = $s.Repo
          Lines = $lines
          Path  = $rel
        }
      }
    }
}

$monoliths = @($monoliths | Sort-Object Lines -Descending)
$report.monoliths = $monoliths
Write-Info "Найдено файлов > $MonolithThreshold строк: $($monoliths.Count)"
foreach ($m in ($monoliths | Select-Object -First 15)) {
  Write-Host ("         {0,5}  {1}/{2}" -f $m.Lines, $m.Repo, $m.Path)
}

$cssFiles = @("src\app\approved-design.css", "src\app\cinema.css", "src\app\base.css", "src\app\globals.css")
$cssSum = 0
foreach ($cf in $cssFiles) {
  $fp = Join-Path $WebRepo $cf
  if (Test-Path -LiteralPath $fp) {
    $cssSum += (Get-Content -LiteralPath $fp | Measure-Object -Line).Lines
  }
}
$report.webManualCssLines = $cssSum
Write-Info "anipulse-web: суммарный объём ручного CSS рядом с Tailwind 4 = $cssSum строк"

Write-Host "`n=== 2. Предохранитель распила server/*.js (ReadOnlyPaths + check-deploy-drift.sh + DEPLOY.md) ===" -ForegroundColor Cyan
$secConfPath   = Join-Path $AppRepo "server\deploy\anipulse-gateway.security.conf"
$driftPath     = Join-Path $AppRepo "server\deploy\check-deploy-drift.sh"
$deployDocPath = Join-Path $AppRepo "server\deploy\DEPLOY.md"
$secConfText   = [System.IO.File]::ReadAllText($secConfPath)
$driftText     = [System.IO.File]::ReadAllText($driftPath)
$deployDocText = [System.IO.File]::ReadAllText($deployDocPath)

$deployModules = New-Object System.Collections.Generic.HashSet[string]
$deployMatch = [regex]::Match($deployDocText, '(?m)^MODULES="([^"]+)"')
if ($deployMatch.Success) {
  foreach ($tok in ($deployMatch.Groups[1].Value -split '\s+' | Where-Object { $_ })) {
    [void]$deployModules.Add($tok)
  }
}

$srvDir = Join-Path $AppRepo "server"
$srvModules = @(Get-ChildItem -LiteralPath $srvDir -Filter "*.js" -File |
  Where-Object { $_.Name -ne "hls-relay.js" } |
  Select-Object -ExpandProperty Name | Sort-Object)

$missingRo        = @()
$missingDrift     = @()
$missingDeployDoc = @()
foreach ($mod in $srvModules) {
  $roPat = [regex]::Escape("/opt/anipulse/$mod") + '(?:\s|$)'
  if (($secConfText -notmatch $roPat) -and ($secConfText -notmatch 'ReadOnlyPaths=([^\r\n]*\s)?-?/opt/anipulse(?:\s|$)')) {
    $missingRo += $mod
  }
  $drPat = [regex]::Escape("server/$mod")
  if ($driftText -notmatch $drPat) {
    $missingDrift += $mod
  }
  if (-not $deployModules.Contains($mod)) {
    $missingDeployDoc += $mod
  }
}

# Рекурсивно собираем все относительные require('./...') от server/gateway.js
$visitedReq = New-Object System.Collections.Generic.HashSet[string]
$queueReq   = New-Object System.Collections.Generic.Queue[string]
$missingGatewayRequires = @()
$queueReq.Enqueue("gateway.js")
[void]$visitedReq.Add("gateway.js")
while ($queueReq.Count -gt 0) {
  $cur = $queueReq.Dequeue()
  $curPath = Join-Path $srvDir $cur
  if (-not (Test-Path -LiteralPath $curPath)) {
    $missingGatewayRequires += $cur
    continue
  }
  if (-not $deployModules.Contains($cur)) {
    $missingGatewayRequires += "$cur (нет в DEPLOY.md MODULES)"
  }
  $src = [System.IO.File]::ReadAllText($curPath)
  foreach ($m in [regex]::Matches($src, "require\(\s*['""](\./[^'""]+)['""]\s*\)")) {
    $spec = $m.Groups[1].Value.Substring(2)
    if ($spec -notmatch '\.js$') { $spec = "$spec.js" }
    if ($visitedReq.Add($spec)) {
      $queueReq.Enqueue($spec)
    }
  }
}

$report.gatewayCoverage.totalModules           = $srvModules.Count
$report.gatewayCoverage.missingReadOnly        = $missingRo
$report.gatewayCoverage.missingDrift           = $missingDrift
$report.gatewayCoverage.missingDeployDoc       = $missingDeployDoc
$report.gatewayCoverage.missingGatewayRequires = $missingGatewayRequires

if ($missingRo.Count -eq 0 -and $missingDrift.Count -eq 0 -and $missingDeployDoc.Count -eq 0 -and $missingGatewayRequires.Count -eq 0) {
  Write-Ok "Все $($srvModules.Count) модулей server/*.js и рекурсивные импорты gateway.js покрыты в ReadOnlyPaths, check-deploy-drift.sh и DEPLOY.md"
} else {
  if ($missingRo.Count -gt 0)              { Write-Fail "Вне ReadOnlyPaths (anipulse-gateway.security.conf): $($missingRo -join ', ')" }
  if ($missingDrift.Count -gt 0)           { Write-Fail "Вне check-deploy-drift.sh: $($missingDrift -join ', ')" }
  if ($missingDeployDoc.Count -gt 0)       { Write-Fail "Вне DEPLOY.md MODULES: $($missingDeployDoc -join ', ')" }
  if ($missingGatewayRequires.Count -gt 0) { Write-Fail "Рекурсивные импорты gateway.js вне комплекта выкладки: $($missingGatewayRequires -join ', ')" }
}

Write-Host "`n=== 3. Детектор техдолга, мусора и рассинхрона метаданных ===" -ForegroundColor Cyan

function Add-HygieneFlag([string]$Category, [string]$Detail) {
  $report.hygieneFlags += [PSCustomObject]@{ Category = $Category; Detail = $Detail }
  Write-Warn "${Category}: $Detail"
}

foreach ($stale in @(
  @{ Cat = "anipulse-web"; Path = (Join-Path $WebRepo ".claude\worktrees\Player.orig.tsx"); Label = ".claude/worktrees/Player.orig.tsx (архивный клон плеера)" },
  @{ Cat = "anipulse-web"; Path = (Join-Path $WebRepo "public\brand\cloudtips-banner-clean.png"); Label = "public/brand/cloudtips-banner-clean.png (устаревший провайдер CloudTips)" },
  @{ Cat = "anipulse-web"; Path = (Join-Path $WebRepo "public\brand\cloudtips-banner-cyber.png"); Label = "public/brand/cloudtips-banner-cyber.png (устаревший провайдер CloudTips)" },
  @{ Cat = "anipulse-web"; Path = (Join-Path $WebRepo "public\screenshots\tv\1.1.2"); Label = "public/screenshots/tv/1.1.2/ (устаревшие ТВ-скриншоты 1.1.2 рядом с public/screenshots/tv/*.webp)" },
  @{ Cat = "anime-app";    Path = (Join-Path $AppRepo "store-assets\DTF-AND-4PDA-DRAFTS.md"); Label = "store-assets/DTF-AND-4PDA-DRAFTS.md (устаревшие черновики DTF)" },
  @{ Cat = "AnimuPuls_TG"; Path = (Join-Path $TgRepo  "parsers\_deprecated_manga.py"); Label = "parsers/_deprecated_manga.py (помечен deprecated)" },
  @{ Cat = "AnimuPuls_TG"; Path = (Join-Path $TgRepo  ".worktrees"); Label = ".worktrees/ (остаточный каталог worktree)" }
)) {
  if (Test-Path -LiteralPath $stale.Path) {
    Add-HygieneFlag $stale.Cat $stale.Label
  }
}

$deadRootTvScreens = @(Get-ChildItem -LiteralPath (Join-Path $WebRepo "public\screenshots\tv") -Filter "*.png" -File -ErrorAction SilentlyContinue)
if ($deadRootTvScreens.Count -gt 0) {
  Add-HygieneFlag "anipulse-web" "В корне public/screenshots/tv/ лежат $($deadRootTvScreens.Count) неиспользуемых .png дубля рядом с активными public/screenshots/tv/*.webp"
}

$probeScripts = @(Get-ChildItem -LiteralPath (Join-Path $TgRepo "scripts") -Filter "_*.py" -File -ErrorAction SilentlyContinue)
if ($probeScripts.Count -gt 0) {
  Add-HygieneFlag "AnimuPuls_TG" "Отладочные scripts/_*.py: $($probeScripts.Count) шт. ($((($probeScripts | Select-Object -First 5 | ForEach-Object Name) -join ', '))...)"
}

$srcOgFont = Join-Path $WebRepo "src\assets\fonts\onest-400.ttf"
$deadOnestTtf = Join-Path $WebRepo "public\fonts\onest.ttf"
if (Test-Path -LiteralPath $srcOgFont) {
  $publicTtfFonts = @(Get-ChildItem -LiteralPath (Join-Path $WebRepo "public\fonts") -Filter "*.ttf" -File -ErrorAction SilentlyContinue)
  if ($publicTtfFonts.Count -gt 0) {
    Add-HygieneFlag "anipulse-web" "В public/fonts/ лежат лишние .ttf файлы при наличии src/assets/fonts/onest-400.ttf: $(($publicTtfFonts | ForEach-Object Name) -join ', ')"
  }
} else {
  if (Test-Path -LiteralPath $deadOnestTtf) {
    Add-HygieneFlag "anipulse-web" "public/fonts/onest.ttf (неиспользуемый дубль рядом с onest.woff2; для Satori OG требуются только onest-{400,700,800}.ttf в public/fonts/ или src/assets/fonts/)"
  }
  $extraTtfFonts = @(Get-ChildItem -LiteralPath (Join-Path $WebRepo "public\fonts") -Filter "*.ttf" -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notin @("onest.ttf", "onest-400.ttf", "onest-700.ttf", "onest-800.ttf") })
  if ($extraTtfFonts.Count -gt 0) {
    Add-HygieneFlag "anipulse-web" "В public/fonts лежат лишние .ttf файлы: $(($extraTtfFonts | ForEach-Object Name) -join ', ')"
  }
}

$tiktokVerifs = @(Get-ChildItem -LiteralPath (Join-Path $WebRepo "public") -Filter "tiktok*.txt" -File -ErrorAction SilentlyContinue)
if ($tiktokVerifs.Count -gt 1) {
  Add-HygieneFlag "anipulse-web" "В public/ лежит $($tiktokVerifs.Count) файлов верификации tiktok*.txt (проверить актуальный)"
}

$oldApks = @(Get-ChildItem -LiteralPath (Join-Path $AppRepo "output") -Include "*.apk","*.aab" -File -ErrorAction SilentlyContinue)
if ($oldApks.Count -gt 0) {
  Add-HygieneFlag "anime-app" "В output/ лежат $($oldApks.Count) старых локальных APK/AAB (проверить актуальность)"
}

$srvPkg  = Get-Content -LiteralPath (Join-Path $AppRepo "server\package.json") -Raw | ConvertFrom-Json
$srvVer  = Get-Content -LiteralPath (Join-Path $AppRepo "server\app-version.json") -Raw | ConvertFrom-Json
if ($srvPkg.version -ne $srvVer.versionName) {
  Add-HygieneFlag "anime-app/server" "server/package.json version='$($srvPkg.version)' расходится с app-version.json '$($srvVer.versionName)'"
}

$reqLines = @(Get-Content -LiteralPath (Join-Path $TgRepo "requirements.txt") | Where-Object { $_ -and ($_ -notmatch '^\s*#') })
$unpinnedReqs = @($reqLines | Where-Object { $_ -notmatch '==' })
if ($unpinnedReqs.Count -gt 0) {
  Add-HygieneFlag "AnimuPuls_TG" "requirements.txt содержит $($unpinnedReqs.Count) из $($reqLines.Count) незафиксированных версий без == (нет lock-файла)"
}

if ($report.hygieneFlags.Count -eq 0) {
  Write-Ok "Флагов техдолга и мусора не обнаружено"
}

Write-Host "`n=== 4. Паритет ассетов, App Links и HTML-документов Яндекс ТВ ===" -ForegroundColor Cyan

$webAvatars = @(Get-ChildItem -LiteralPath (Join-Path $WebRepo "public\avatars") -Filter "avatar_*.webp" -File).Count
$appAvatars = @(Get-ChildItem -LiteralPath (Join-Path $AppRepo "app\src\main\res\drawable-nodpi") -Filter "avatar_*.webp" -File).Count
$webBadges  = @(Get-ChildItem -LiteralPath (Join-Path $WebRepo "public\badges") -Filter "*.webp" -File).Count
$appBadges  = @(Get-ChildItem -LiteralPath (Join-Path $AppRepo "app\src\main\res\drawable-nodpi") -Filter "badge_*.webp" -File).Count

$report.assetParity = [ordered]@{
  webAvatars = $webAvatars
  appAvatars = $appAvatars
  webBadges  = $webBadges
  appBadges  = $appBadges
}

if ($webAvatars -eq $appAvatars -and $webBadges -eq $appBadges) {
  Write-Ok "Паритет ассетов Web <-> Android: аватары $webAvatars/$appAvatars, медальоны $webBadges/$appBadges"
} else {
  Write-Fail "Рассинхрон ассетов Web <-> Android: аватары $webAvatars/$appAvatars, медальоны $webBadges/$appBadges"
}

$assetLinksPath = Join-Path $WebRepo "public\.well-known\assetlinks.json"
$gatewayJsPath  = Join-Path $AppRepo "server\gateway.js"
if (Test-Path -LiteralPath $assetLinksPath) {
  try {
    $al = Get-Content -LiteralPath $assetLinksPath -Raw | ConvertFrom-Json
    $pkg = $al[0].target.package_name
    $fp  = $al[0].target.sha256_cert_fingerprints[0]
    $report.assetParity.assetLinksPkg = $pkg
    $report.assetParity.assetLinksFingerprintValid = ($fp -match '^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$')
    if ($pkg -eq "com.anipulse.app" -and $report.assetParity.assetLinksFingerprintValid) {
      Write-Ok "assetlinks.json валиден (package=$pkg, SHA-256 fingerprint задан)"
    } else {
      Write-Fail "assetlinks.json некорректен (package=$pkg)"
    }
    if (Test-Path -LiteralPath $gatewayJsPath) {
      $gwText = [System.IO.File]::ReadAllText($gatewayJsPath)
      $gwFpMatch = [regex]::Match($gwText, "sha256_cert_fingerprints:\s*\[\s*['""]([0-9A-Fa-f:]+)['""]")
      $gwFp = if ($gwFpMatch.Success) { $gwFpMatch.Groups[1].Value } else { "" }
      $report.assetParity.gatewayAssetLinksMatch = ([bool]$gwFp -and ($gwFp.ToUpperInvariant() -eq [string]$fp.ToUpperInvariant()))
      if ($report.assetParity.gatewayAssetLinksMatch) {
        Write-Ok "assetlinks.json SHA-256 fingerprint совпадает между server/gateway.js и anipulse-web/public/.well-known/assetlinks.json"
      } else {
        Write-Fail "Рассинхрон SHA-256 fingerprint assetlinks.json между server/gateway.js и anipulse-web/public/.well-known/assetlinks.json"
      }
    }
  } catch {
    Write-Fail "assetlinks.json не парсится как JSON: $($_.Exception.Message)"
  }
} else {
  Write-Fail "Отсутствует public/.well-known/assetlinks.json"
}

foreach ($ytvDoc in @("eula.html", "privacy.html")) {
  $p = Join-Path $AppRepo "store-assets\yandex-tv\$ytvDoc"
  if (Test-Path -LiteralPath $p) {
    $ageDays = [math]::Round(((Get-Date) - (Get-Item -LiteralPath $p).LastWriteTime).TotalDays)
    Write-Info "store-assets/yandex-tv/$ytvDoc найден (обновлён ~$ageDays дн. назад — сверить с юрстраницами сайта в Блоке 7)"
  } else {
    Write-Warn "Отсутствует store-assets/yandex-tv/$ytvDoc"
  }
}

Write-Host "`n=== 5. Инвентаризация эндпоинтов /alapi/* (шлюз vs QA-песочница) ===" -ForegroundColor Cyan
$gwFiles = @("gateway.js", "donate.js", "wave3.js", "watch-party.js") | ForEach-Object { Join-Path $AppRepo "server\$_" }
$gwRoutes = New-Object System.Collections.Generic.HashSet[string]
foreach ($f in $gwFiles) {
  if (-not (Test-Path -LiteralPath $f)) { continue }
  $txt = [System.IO.File]::ReadAllText($f)
  foreach ($m in [regex]::Matches($txt, '(/alapi/[a-zA-Z0-9_/-]+)')) {
    [void]$gwRoutes.Add($m.Groups[1].Value.TrimEnd('/'))
  }
}

$sbPath = Join-Path $AppRepo "scripts\qa-sandbox-gateway.mjs"
$sbRoutes = New-Object System.Collections.Generic.HashSet[string]
if (Test-Path -LiteralPath $sbPath) {
  $sbTxt = [System.IO.File]::ReadAllText($sbPath)
  foreach ($m in [regex]::Matches($sbTxt, '(/alapi/[a-zA-Z0-9_/-]+)')) {
    [void]$sbRoutes.Add($m.Groups[1].Value.TrimEnd('/'))
  }
}

$report.alapiInventory = [ordered]@{
  gatewayUniquePrefixes = $gwRoutes.Count
  sandboxUniquePrefixes = $sbRoutes.Count
}
Write-Info "Уникальных префиксов /alapi/*: в коде шлюза = $($gwRoutes.Count), в qa-sandbox-gateway.mjs = $($sbRoutes.Count)"

if ($Remote) {
  Write-Host "`n=== 6. Read-Only срез DNS (SPF/DMARC) и размеров JSON-баз на VPS (-Remote) ===" -ForegroundColor Cyan

  try {
    $spfTxt = @(Resolve-DnsName -Name "anipulsetv.ru" -Type TXT -ErrorAction Stop | Where-Object { $_.Strings -match 'v=spf1' } | ForEach-Object { $_.Strings -join '' })
    $dmarcTxt = @(Resolve-DnsName -Name "_dmarc.anipulsetv.ru" -Type TXT -ErrorAction SilentlyContinue | Where-Object { $_.Strings -match 'v=DMARC1' } | ForEach-Object { $_.Strings -join '' })
    $report.remote.spfPresent   = ($spfTxt.Count -gt 0)
    $report.remote.dmarcPresent = ($dmarcTxt.Count -gt 0)
    if ($spfTxt.Count -gt 0)   { Write-Ok "DNS SPF (anipulsetv.ru): задан ($($spfTxt[0]))" }
    else                       { Write-Warn "DNS SPF (anipulsetv.ru): НЕ найден (риск попадания писем в спам)" }
    if ($dmarcTxt.Count -gt 0) { Write-Ok "DNS DMARC (_dmarc.anipulsetv.ru): задан ($($dmarcTxt[0]))" }
    else                       { Write-Warn "DNS DMARC (_dmarc.anipulsetv.ru): НЕ найден (ухудшает доставляемость писем)" }
  } catch {
    Write-Warn "DNS-проверка SPF/DMARC не удалась: $($_.Exception.Message)"
  }

  $sizesOut = ssh -o BatchMode=yes -o ConnectTimeout=15 root@anipulsetv.ru "stat -c '%s|%n' /opt/anipulse/*.json /opt/anipulse/*.jsonl 2>/dev/null | sort -rn"
  if ($LASTEXITCODE -eq 0 -and $sizesOut) {
    $totalBytes = 0
    $jsonSizes = @()
    foreach ($line in ($sizesOut -split "`r?`n" | Where-Object { $_ })) {
      $p = $line -split '\|', 2
      if ($p.Count -lt 2) { continue }
      $fname = Split-Path $p[1] -Leaf
      if ($fname -in @("oauth.json","smtp.json")) { continue }
      $bytes = [int64]$p[0]
      $totalBytes += $bytes
      $jsonSizes += [PSCustomObject]@{ File = $fname; Bytes = $bytes; KB = [math]::Round($bytes / 1024, 1) }
    }
    $report.remote.moscowDataFiles = $jsonSizes
    $report.remote.moscowDataTotalKB = [math]::Round($totalBytes / 1024, 1)
    Write-Ok "Moscow VPS: суммарный размер JSON/JSONL-данных = $($report.remote.moscowDataTotalKB) КБ (лимит сервиса MemoryMax=512 МБ)"
    foreach ($row in ($jsonSizes | Select-Object -First 8)) {
      Write-Host ("         {0,8} КБ  {1}" -f $row.KB, $row.File)
    }
  } else {
    Write-Warn "Moscow VPS: не удалось получить размеры JSON-данных по SSH"
  }
}

if ($JsonOut) {
  $outDir = Split-Path -Parent $JsonOut
  if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
  }
  $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $JsonOut -Encoding UTF8
  Write-Info "JSON-снимок базы сохранён: $JsonOut"
}

Write-Host "`nИтог базового замера аудита: критичных сбоев $($script:HardFails), сигналов техдолга $($script:Findings)" -ForegroundColor Cyan
if ($script:HardFails -gt 0 -or ($Strict -and $script:Findings -gt 0)) { exit 1 }
exit 0
