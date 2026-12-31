<#
.SYNOPSIS
  Охранная проверка безопасности экосистемы AniPulse (anipulse-web, anime-app, AnimuPuls_TG).

.DESCRIPTION
  Read-only аудит защитных инвариантов без чтения секретов и без вывода инфраструктурных IP:
    1. Git-хуки, .gitignore (SECURITY_AUDIT_*.md), .dockerignore и отсутствие секретов в индексе.
    2. Защищённые инварианты Android-клиента (AndroidManifest.xml, network_security_config.xml,
       data_extraction_rules.xml, app/build.gradle.kts, proguard-rules.pro).
    3. Статические инварианты кода и systemd/Caddy конфигов (defusedxml, safeJsonLd,
       ReadOnlyPaths шлюза, ReadWritePaths секретов TG/VK, ffmpeg -tls_verify, same-origin /alapi/).
    4. Цепочка поставок и CI (лок-файлы зависимостей, SHA-пины GitHub Actions, pnpm audit).
    5. (По флагу -RemoteStat) Read-only проверка прав доступа (stat chmod/owner) на обоих VPS.

  Флаг -Strict переводит предупреждения бэклога харденинга ([WARN]) в ошибки ([FAIL]).
  Флаг -Offline или QA_OFFLINE=1 исключает сетевой аудит зависимостей и несовместим с -RemoteStat.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -RemoteStat
  powershell -ExecutionPolicy Bypass -File e:\project\project\anime-app\scripts\security-check.ps1 -Strict
#>
param(
  [switch]$Strict,
  [switch]$RemoteStat,
  [string]$RootDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
  [switch]$Offline
)

$ErrorActionPreference = "Stop"
$script:Fails = 0
$script:Warns = 0
$localOnly = $Offline -or $env:QA_OFFLINE -eq '1'
if ($localOnly -and $RemoteStat) {
  Write-Host "[FAIL] -RemoteStat несовместим с -Offline или QA_OFFLINE=1"
  exit 2
}

function Write-Ok([string]$Msg)   { Write-Host "  [OK]   $Msg" -ForegroundColor Green }
function Write-Fail([string]$Msg) { $script:Fails++; Write-Host "  [FAIL] $Msg" -ForegroundColor Red }
function Write-Finding([string]$Msg) {
  if ($Strict) {
    $script:Fails++
    Write-Host "  [FAIL] $Msg" -ForegroundColor Red
  } else {
    $script:Warns++
    Write-Host "  [WARN] $Msg" -ForegroundColor Yellow
  }
}

$WebRepo = Join-Path $RootDir "anipulse-web"
$AppRepo = Join-Path $RootDir "anime-app"
$TgRepo  = Join-Path $RootDir "AnimuPuls_TG"

Write-Host "`n=== 1. Защита репозиториев, .gitignore, .dockerignore и pre-commit ===" -ForegroundColor Cyan
foreach ($entry in @(
  @{ Name = "anipulse-web"; Path = $WebRepo },
  @{ Name = "anime-app";    Path = $AppRepo },
  @{ Name = "AnimuPuls_TG"; Path = $TgRepo }
)) {
  $n = $entry.Name
  $p = $entry.Path
  if (-not (Test-Path $p)) {
    Write-Fail "${n}: каталог не найден ($p)"
    continue
  }

  $gi = Join-Path $p ".gitignore"
  $giText = if (Test-Path $gi) { [System.IO.File]::ReadAllText($gi) } else { "" }
  if ($giText -notmatch 'SECURITY_AUDIT_\*\.md') {
    Write-Fail "${n}: в .gitignore отсутствует маска SECURITY_AUDIT_*.md (отчёты уязвимостей нельзя пушить в git)"
  } else {
    Write-Ok "${n}: SECURITY_AUDIT_*.md закрыт в .gitignore"
  }

  $hook = Join-Path $p ".githooks\pre-commit"
  if (-not (Test-Path $hook)) {
    Write-Fail "${n}: отсутствует .githooks/pre-commit"
  } else {
    $hookBytes = [System.IO.File]::ReadAllBytes($hook)
    $hookText = [System.IO.File]::ReadAllText($hook)
    if ($hookBytes -contains 13) {
      Write-Fail "${n}: .githooks/pre-commit содержит CRLF (\r)"
    } elseif ($hookText -notmatch 'SECURITY_AUDIT_') {
      Write-Fail "${n}: .githooks/pre-commit не блокирует SECURITY_AUDIT_*.md"
    } else {
      Write-Ok "${n}: .githooks/pre-commit активен (LF, блокировка секретов и SECURITY_AUDIT_*.md)"
    }
  }

  $trackedAudit = @(git -C $p ls-files "SECURITY_AUDIT_*.md" "*.dpapi" "*.jks" "*.keystore" ".env" ".env.*" 2>$null |
    Where-Object { $_ -and ($_ -notmatch '\.(example|sample|template)$') })
  if ($trackedAudit.Count -gt 0) {
    Write-Fail "${n}: в git-индексе обнаружены чувствительные файлы: $($trackedAudit -join ', ')"
  }
}

$dockerIgnorePath = Join-Path $WebRepo ".dockerignore"
$dockerIgnoreText = if (Test-Path $dockerIgnorePath) { [System.IO.File]::ReadAllText($dockerIgnorePath) } else { "" }
if (($dockerIgnoreText -notmatch '\.dpapi') -or ($dockerIgnoreText -notmatch 'SECURITY_AUDIT_')) {
  Write-Fail "anipulse-web/.dockerignore не исключает *.dpapi и SECURITY_AUDIT_*.md"
} else {
  Write-Ok "anipulse-web/.dockerignore исключает локальные секреты, архивы и отчёты аудита"
}

Write-Host "`n=== 2. Неприкосновенные инварианты Android-клиента (Read-Only) ===" -ForegroundColor Cyan
$manifestPath = Join-Path $AppRepo "app\src\main\AndroidManifest.xml"
$netSecPath   = Join-Path $AppRepo "app\src\main\res\xml\network_security_config.xml"
$extractPath  = Join-Path $AppRepo "app\src\main\res\xml\data_extraction_rules.xml"
$gradlePath   = Join-Path $AppRepo "app\build.gradle.kts"
$proguardPath = Join-Path $AppRepo "app\proguard-rules.pro"

$manifestText = [System.IO.File]::ReadAllText($manifestPath)
if (($manifestText -match 'android:allowBackup="false"') -and
    ($manifestText -match 'android:usesCleartextTraffic="false"') -and
    ($manifestText -match 'android:networkSecurityConfig="@xml/network_security_config"') -and
    ($manifestText -match 'android:dataExtractionRules="@xml/data_extraction_rules"')) {
  Write-Ok "AndroidManifest.xml: allowBackup=false, usesCleartextTraffic=false, networkSecurityConfig, dataExtractionRules"
} else {
  Write-Fail "AndroidManifest.xml: нарушен один из базовых защитных атрибутов application"
}

$netSecText = [System.IO.File]::ReadAllText($netSecPath)
if (($netSecText -match 'cleartextTrafficPermitted="false"') -and
    ($netSecText -match '<certificates\s+src="system"\s*/>') -and
    ($netSecText -notmatch 'src="user"')) {
  Write-Ok "network_security_config.xml: только системные CA, cleartext запрещён"
} else {
  Write-Fail "network_security_config.xml: обнаружено ослабление TLS / доверия сертификатам"
}

$extractText = [System.IO.File]::ReadAllText($extractPath)
if (($extractText -match '<cloud-backup[\s>]') -and ($extractText -match '<device-transfer[\s>]')) {
  Write-Ok "data_extraction_rules.xml: cloud-backup и device-transfer присутствуют"
} else {
  Write-Fail "data_extraction_rules.xml: отсутствуют правила cloud-backup / device-transfer"
}

$gradleText = [System.IO.File]::ReadAllText($gradlePath)
if (($gradleText -match 'enableV1Signing\s*=\s*false') -and ($gradleText -match 'RELEASE_CERT_SHA256')) {
  Write-Ok "app/build.gradle.kts: enableV1Signing=false и проверка RELEASE_CERT_SHA256 на месте"
} else {
  Write-Fail "app/build.gradle.kts: нарушена конфигурация подписи v2/v3 или RELEASE_CERT_SHA256"
}

$proguardText = [System.IO.File]::ReadAllText($proguardPath)
if ($proguardText -match 'assumenosideeffects\s+class\s+android\.util\.Log') {
  Write-Ok "app/proguard-rules.pro: удаление вызовов android.util.Log в release активно"
} else {
  Write-Fail "app/proguard-rules.pro: отсутствует правило вырезания android.util.Log"
}

Write-Host "`n=== 3. Статические инварианты кода и серверных конфигураций ===" -ForegroundColor Cyan

# 3.1 AnimuPuls_TG: запрет xml.etree.ElementTree (только defusedxml)
$tgPyRoots = @((Join-Path $TgRepo "bot"),(Join-Path $TgRepo "parsers"),(Join-Path $TgRepo "shorts"),(Join-Path $TgRepo "scripts"))
$tgVkBotDir = Join-Path $TgRepo "vk_bot"
if (Test-Path $tgVkBotDir) { $tgPyRoots += $tgVkBotDir }
$unsafeXml = @(Get-ChildItem -Path $tgPyRoots -Filter "*.py" -Recurse -File |
  Select-String -Pattern '^\s*(import|from)\s+xml\.etree' )
if ($unsafeXml.Count -gt 0) {
  Write-Fail "AnimuPuls_TG: обнаружен небезопасный импорт xml.etree вместо defusedxml ($($unsafeXml.Count) шт.)"
} else {
  Write-Ok "AnimuPuls_TG: везде используется defusedxml (0 импортов xml.etree)"
}

# 3.2 AnimuPuls_TG: systemd-юниты с ротацией OAuth-токенов и ProtectSystem=strict обязаны иметь /etc/anipulse/secrets в ReadWritePaths
# (anipulse-vk-bot.service и bot.service только читают статичные токены и намеренно остаются read-only.)
$readOnlyTokenUnits = @("anipulse-vk-bot.service", "bot.service")
$badSecretUnits = @()
Get-ChildItem -Path (Join-Path $TgRepo "deploy") -Filter "*.service" -File |
  Where-Object { $_.Name -notin $readOnlyTokenUnits } |
  ForEach-Object {
  $uText = [System.IO.File]::ReadAllText($_.FullName)
  if (($uText -match 'ProtectSystem=strict') -and ($uText -match 'ANIPULSE_SECRETS_DIR=/etc/anipulse/secrets')) {
    if ($uText -notmatch 'ReadWritePaths=.*\/etc\/anipulse\/secrets') {
      $badSecretUnits += $_.Name
    }
  }
}
if ($badSecretUnits.Count -gt 0) {
  Write-Finding "AnimuPuls_TG: юниты с ProtectSystem=strict без /etc/anipulse/secrets в ReadWritePaths (риск потери ротируемого refresh_token): $($badSecretUnits -join ', ')"
} else {
  Write-Ok "AnimuPuls_TG: все systemd-юниты с ротацией токенов имеют доступ к /etc/anipulse/secrets"
}

# 3.3 AnimuPuls_TG: ffmpeg -tls_verify 1 при сетевом чтении HLS (shorts/aniliberty.py после распила moment.py)
$anilibertyPath = Join-Path $TgRepo "shorts\aniliberty.py"
$momentTlsPath = if (Test-Path $anilibertyPath) { $anilibertyPath } else { Join-Path $TgRepo "shorts\moment.py" }
$momentText = [System.IO.File]::ReadAllText($momentTlsPath)
if ($momentText -notmatch '-tls_verify') {
  Write-Finding "AnimuPuls_TG/shorts/aniliberty.py: вызовы ffmpeg по HTTPS HLS не передают '-tls_verify 1'"
} else {
  Write-Ok "AnimuPuls_TG/shorts/aniliberty.py: включена проверка TLS-сертификатов в ffmpeg (-tls_verify 1)"
}

# 3.4 anipulse-web: safeJsonLd для application/ld+json
$unsafeJsonLd = @(Get-ChildItem -Path (Join-Path $WebRepo "src") -Include "*.ts","*.tsx" -Recurse -File |
  Select-String -Pattern 'dangerouslySetInnerHTML=\{\{\s*__html:\s*JSON\.stringify')
if ($unsafeJsonLd.Count -gt 0) {
  Write-Fail "anipulse-web: обнаружен сырой JSON.stringify в dangerouslySetInnerHTML вместо safeJsonLd ($($unsafeJsonLd.Count) шт.)"
} else {
  Write-Ok "anipulse-web: все JSON-LD блоки сериализуются через safeJsonLd()"
}

# 3.5 anipulse-web: отсутствие захардкоженной генерации URL https://anipulsetv.ru/alapi/ в клиентском коде
# (Avatar.tsx и PosterImage.tsx сравнивают строку с https://anipulsetv.ru/alapi/, чтобы заменить её на /alapi/)
$hardcodedAlapi = @(Get-ChildItem -Path (Join-Path $WebRepo "src\components"),(Join-Path $WebRepo "src\lib") -Include "*.ts","*.tsx" -Recurse -File |
  Where-Object { $_.Name -notin @("api.ts","Avatar.tsx","PosterImage.tsx") } |
  Select-String -Pattern 'https://anipulsetv\.ru/alapi/')
if ($hardcodedAlapi.Count -gt 0) {
  $locs = ($hardcodedAlapi | ForEach-Object { "$($_.Filename):$($_.LineNumber)" }) -join ", "
  Write-Finding "anipulse-web: захардкоженный https://anipulsetv.ru/alapi/ вместо same-origin /alapi/: $locs"
} else {
  Write-Ok "anipulse-web: клиентские модули соблюдают правило same-origin /alapi/"
}

# 3.6 anime-app/server: покрытие всех server/*.js в anipulse-gateway.security.conf (ReadOnlyPaths)
$secConfText = [System.IO.File]::ReadAllText((Join-Path $AppRepo "server\deploy\anipulse-gateway.security.conf"))
$missingRoModules = @()
Get-ChildItem -Path (Join-Path $AppRepo "server") -Filter "*.js" -File |
  Where-Object { $_.Name -ne "hls-relay.js" } |
  ForEach-Object {
    $modPattern = [regex]::Escape("/opt/anipulse/$($_.Name)") + '(?:\s|$)'
    if (($secConfText -notmatch $modPattern) -and ($secConfText -notmatch 'ReadOnlyPaths=([^\r\n]*\s)?-?/opt/anipulse(?:\s|$)')) {
      $missingRoModules += $_.Name
    }
  }
if ($missingRoModules.Count -gt 0) {
  Write-Finding "anime-app/server: модули вне ReadOnlyPaths в anipulse-gateway.security.conf ($($missingRoModules.Count) шт.): $($missingRoModules -join ', ')"
} else {
  Write-Ok "anime-app/server: все боевые модули шлюза защищены ReadOnlyPaths"
}

# 3.7 Синхронность CSP между Caddyfile и справочным сниппетом
$caddyText = [System.IO.File]::ReadAllText((Join-Path $AppRepo "server\deploy\Caddyfile"))
$cspSnippetText = [System.IO.File]::ReadAllText((Join-Path $AppRepo "server\deploy\anipulsetv-csp.snippet.Caddyfile"))
$snippetLine = ($cspSnippetText -split "`r?`n" | Where-Object { $_ -match '^Content-Security-Policy\s+"' } | Select-Object -First 1)
if ($snippetLine -and ($caddyText.Contains($snippetLine.Trim()))) {
  Write-Ok "Caddyfile и anipulsetv-csp.snippet.Caddyfile синхронизированы по CSP"
} else {
  Write-Fail "Рассинхрон Content-Security-Policy между Caddyfile и anipulsetv-csp.snippet.Caddyfile"
}

Write-Host "`n=== 4. Цепочка поставок, лок-файлы и GitHub Actions ===" -ForegroundColor Cyan

if (Test-Path (Join-Path $WebRepo "pnpm-lock.yaml")) {
  Write-Ok "anipulse-web: pnpm-lock.yaml присутствует"
} else {
  Write-Fail "anipulse-web: отсутствует pnpm-lock.yaml"
}

if (Test-Path (Join-Path $AppRepo "server\package-lock.json")) {
  Write-Ok "anime-app/server: package-lock.json присутствует (CI npm-audit активен)"
} else {
  Write-Finding "anime-app/server: отсутствует server/package-lock.json (CI npm-audit пропускает server/package.json)"
}

$gradleLocks = @(Get-ChildItem -Path $AppRepo -Filter "*gradle.lockfile" -Recurse -File -ErrorAction SilentlyContinue)
$appSecWfText = [System.IO.File]::ReadAllText((Join-Path $AppRepo ".github\workflows\security.yml"))
if ($gradleLocks.Count -gt 0 -or ($appSecWfText -match '--write-locks' -and $appSecWfText -match 'trivy-action')) {
  Write-Ok "anime-app: Trivy получает актуальный Gradle dependency graph (lockfile / CI --write-locks)"
} else {
  Write-Finding "anime-app: отсутствует gradle.lockfile или генерация --write-locks в CI (Trivy fs-скан не видит транзитивные Android-зависимости)"
}

# Проверка SHA-пинов GitHub Actions во всех 3 репозиториях
$unpinnedActions = @()
foreach ($repoPath in @($WebRepo, $AppRepo, $TgRepo)) {
  $wfDir = Join-Path $repoPath ".github\workflows"
  if (Test-Path $wfDir) {
    Get-ChildItem -Path $wfDir -Filter "*.yml" -File | ForEach-Object {
      $wfName = "$(Split-Path $repoPath -Leaf)/$($_.Name)"
      Select-String -Path $_.FullName -Pattern '^\s*-?\s*uses:\s*([^\s#]+)' | ForEach-Object {
        $ref = $_.Matches[0].Groups[1].Value
        if ($ref -notmatch '@[0-9a-f]{40}$') {
          $unpinnedActions += "${wfName}:$($_.LineNumber) ($ref)"
        }
      }
    }
  }
}
if ($unpinnedActions.Count -gt 0) {
  Write-Finding "GitHub Actions без 40-символьного commit SHA пина: $($unpinnedActions.Count) использований"
} else {
  Write-Ok "Все GitHub Actions во всех 3 репозиториях закреплены по полному commit SHA"
}

# Проверка отсутствия немого маскирования сбоев Semgrep через '|| true'
$maskedSemgrep = @()
foreach ($repoPath in @($WebRepo, $AppRepo, $TgRepo)) {
  $secWf = Join-Path $repoPath ".github\workflows\security.yml"
  if (Test-Path $secWf) {
    $secText = [System.IO.File]::ReadAllText($secWf)
    if ($secText -match '--metrics\s+off\s*\|\|\s*true') {
      $maskedSemgrep += (Split-Path $repoPath -Leaf)
    }
  }
}
if ($maskedSemgrep.Count -gt 0) {
  Write-Fail "Обнаружен '|| true' на semgrep scan в security.yml: $($maskedSemgrep -join ', ')"
} else {
  Write-Ok "Semgrep во всех 3 репозиториях не маскирует ошибки запуска через '|| true'"
}

# Проверка pnpm audit --prod в anipulse-web
if ($localOnly) {
  Write-Host "  [SKIP] pnpm audit --prod (offline). Сетевой аудит зависимостей не выполнен." -ForegroundColor Yellow
} else {
  Push-Location $WebRepo
  try {
    $auditOut = & pnpm.cmd audit --prod --json 2>$null | Out-String
    $auditExit = $LASTEXITCODE
    $auditJson = $auditOut | ConvertFrom-Json -ErrorAction Stop
    $meta = $auditJson.metadata.vulnerabilities
    foreach ($level in 'critical', 'high', 'moderate', 'low') {
      if ($meta.$level -isnot [int] -and $meta.$level -isnot [long]) { throw 'audit_incomplete' }
      if ($meta.$level -lt 0) { throw 'audit_invalid' }
    }
    $critHigh = $meta.critical + $meta.high
    $modLow = $meta.moderate + $meta.low
    if ($auditJson.error -or ($auditExit -ne 0 -and $critHigh -eq 0 -and $modLow -eq 0)) {
      throw 'audit_unavailable'
    }
    if ($critHigh -gt 0) {
      Write-Fail "anipulse-web pnpm audit: critical=$($meta.critical), high=$($meta.high), moderate=$($meta.moderate), low=$($meta.low)"
    } elseif ($modLow -gt 0) {
      Write-Finding "anipulse-web pnpm audit: 0 high/critical, но есть moderate=$($meta.moderate), low=$($meta.low)"
    } else {
      Write-Ok "anipulse-web pnpm audit: 0 известных уязвимостей в prod-зависимостях"
    }
  } catch {
    Write-Fail "anipulse-web pnpm audit: audit_unavailable. Не получен корректный отчёт."
  } finally {
    Pop-Location
  }
}

if ($RemoteStat) {
  Write-Host "`n=== 5. Read-Only проверка прав доступа на боевых VPS (-RemoteStat) ===" -ForegroundColor Cyan
  $moscowOut = ssh -o BatchMode=yes -o ConnectTimeout=15 root@anipulsetv.ru "stat -c '%a|%U:%G|%n' /opt/anipulse/auth-secret /opt/anipulse/edge-proxy-secret /opt/anipulse/kodik-proxy /opt/anipulse/kodik-token /opt/anipulse/oauth.json /opt/anipulse/smtp.json /opt/anipulse/yoomoney-secret /opt/anipulse/users.json /opt/anipulse/donations.json /opt/anipulse/notifications.json /opt/anipulse/kodik-check.js 2>/dev/null && { [ ! -e /opt/anipulse/tg-bridge-secret ] || stat -c '%a|%U:%G|%n' /opt/anipulse/tg-bridge-secret 2>/dev/null; }"
  if ($LASTEXITCODE -ne 0 -or -not $moscowOut) {
    Write-Fail "Moscow VPS: не удалось выполнить read-only проверку stat"
  } else {
    $badSecrets = @()
    $looseData  = @()
    foreach ($line in ($moscowOut -split "`r?`n" | Where-Object { $_ })) {
      $parts = $line -split '\|', 3
      if ($parts.Count -lt 3) { continue }
      $mode = $parts[0]; $owner = $parts[1]; $fname = Split-Path $parts[2] -Leaf
      if ($fname -in @("auth-secret","edge-proxy-secret","tg-bridge-secret","kodik-proxy","kodik-token","oauth.json","smtp.json","yoomoney-secret","users.json")) {
        if ($mode -ne "600" -and $mode -ne "400" -and $mode -ne "440") {
          $badSecrets += "${fname}($mode)"
        }
      } elseif ($fname -in @("donations.json","notifications.json")) {
        if ($mode -ne "600") {
          $looseData += "${fname}($mode)"
        }
      }
    }
    if ($badSecrets.Count -gt 0) {
      Write-Fail "Moscow VPS: ослаблены права на секретах/users.json: $($badSecrets -join ', ')"
    } else {
      Write-Ok "Moscow VPS: все ключевые секреты и users.json имеют строгие права 0600"
    }
    if ($looseData.Count -gt 0) {
      Write-Finding "Moscow VPS: JSON-файлы данных с правами шире 0600: $($looseData -join ', ')"
    }
  }

  $nlOut = ssh -o BatchMode=yes -o ConnectTimeout=15 root@anipulsetv.duckdns.org "stat -c '%a|%U:%G|%n' /etc/caddy/anipulse-edge-secret.caddy /etc/anipulse/edge-proxy-secret /etc/anipulse/tg-notify.json /etc/anipulse/secrets/* /opt/anipulse/AnimuPuls_TG/.env 2>/dev/null && { [ ! -e /etc/anipulse/tg-bridge-secret ] || stat -c '%a|%U:%G|%n' /etc/anipulse/tg-bridge-secret 2>/dev/null; }"
  if ($LASTEXITCODE -ne 0 -or -not $nlOut) {
    Write-Fail "NL Edge VPS: не удалось выполнить read-only проверку stat"
  } else {
    $badNlSecrets = @()
    foreach ($line in ($nlOut -split "`r?`n" | Where-Object { $_ })) {
      $parts = $line -split '\|', 3
      if ($parts.Count -lt 3) { continue }
      $mode = $parts[0]; $fname = Split-Path $parts[2] -Leaf
      if ($mode -ne "600" -and $mode -ne "400" -and $mode -ne "440") {
        $badNlSecrets += "${fname}($mode)"
      }
    }
    if ($badNlSecrets.Count -gt 0) {
      Write-Fail "NL Edge VPS: ослаблены права на секретах: $($badNlSecrets -join ', ')"
    } else {
      Write-Ok "NL Edge VPS: все секреты Caddy, релея, бота и OAuth закрыты правами 0600"
    }
  }

  # Проверка шифрованных бэкапов на Москве и off-site репликации на NL (без копирования ключа на NL)
  $mskEnc = ssh -o BatchMode=yes -o ConnectTimeout=15 root@anipulsetv.ru "stat -c '%a|%n' /etc/anipulse/backup.key 2>/dev/null; ls -1t /opt/anipulse/backups/anipulse-backup-*.json.gz.enc 2>/dev/null | head -n 1 | xargs -r stat -c '%a|%s|%n'"
  $nlEnc = ssh -o BatchMode=yes -o ConnectTimeout=15 root@anipulsetv.duckdns.org "test ! -e /etc/anipulse/backup.key && echo KEY_ABSENT; ls -1t /opt/anipulse/backups-moscow/anipulse-backup-*.json.gz.enc 2>/dev/null | head -n 1 | xargs -r stat -c '%a|%s|%n'"
  if (($mskEnc -match '^(440|400|600)\|/etc/anipulse/backup\.key') -and ($mskEnc -match '(?m)^600\|\d+\|/opt/anipulse/backups/.*\.json\.gz\.enc')) {
    Write-Ok "Moscow VPS: ключ /etc/anipulse/backup.key (0440) и шифрованный бэкап *.json.gz.enc (0600) на месте"
  } else {
    Write-Finding "Moscow VPS: не подтверждены /etc/anipulse/backup.key или свежий шифрованный бэкап *.json.gz.enc (0600)"
  }
  if (($nlEnc -match 'KEY_ABSENT') -and ($nlEnc -match '(?m)^600\|\d+\|/opt/anipulse/backups-moscow/.*\.json\.gz\.enc')) {
    Write-Ok "NL Edge VPS: off-site реплика *.json.gz.enc (0600) на месте, ключ backup.key отсутствует"
  } else {
    Write-Finding "NL Edge VPS: не подтверждена off-site реплика *.json.gz.enc (0600) или обнаружен лишний backup.key"
  }
}

Write-Host "`nИтог проверки безопасности: ошибок $($script:Fails), предупреждений бэклога $($script:Warns)" -ForegroundColor Cyan
if ($script:Fails -gt 0) { exit 1 }
exit 0
