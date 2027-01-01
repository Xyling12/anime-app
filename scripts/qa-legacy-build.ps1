# Отладочные сборки для проверки обновления только в Android Emulator.
# Не меняет рабочие деревья, не запускает ADB, не собирает релиз.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet("1.2.1", "1.2.7", "1.2.8", "1.2.13", "current")][string]$Version,
    [Parameter(Mandatory)][ValidateSet("direct", "rustore")][string]$Flavor,
    [Parameter(Mandatory)][string]$Workspace,
    [switch]$CompatUi37
)

$ErrorActionPreference = 'Stop'
if ($CompatUi37 -and $Version -ne '1.2.1') { throw 'CompatUi37 is only for the 1.2.1 fixture.' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$reports = Join-Path $root 'qa-report'
$work = Get-Item -LiteralPath $Workspace
if (!$work.PSIsContainer -or $work.Parent.FullName -ne $reports -or
    ($work.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ($work.Parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a separate task directory under qa-report.'
}
$commits = @{
    '1.2.1' = 'c18ee995a43ddf387005596142155ac2bc19acd7'
    '1.2.7' = '7dd68910f6aa9031c0749a121aa59decaa70eef8'
    '1.2.8' = '4f4d68e53485a741272f310ff0cb63350ca163ad'
    '1.2.13' = '67a80f5ea6a42edd987c4988e6e5da0e035e7035'
}
$workDir = $work.FullName
$outDir = Join-Path $workDir "upgrade-$Version-$Flavor"
if ($CompatUi37) { $outDir += '-compat-ui' }
if ((Test-Path -LiteralPath $outDir) -or (Test-Path -LiteralPath "$outDir.zip")) {
    throw 'Use an empty destination for each build.'
}
$wrapper = Join-Path $root 'gradlew.bat'
$task = if ($Flavor -eq 'rustore') { ':app:assembleRustoreDebug' } else { ':app:assembleDirectDebug' }
$platform = $env:ANDROID_HOME
if (!$platform) { $platform = $env:ANDROID_SDK_ROOT }
if (!$platform) { throw 'Set ANDROID_HOME for this process.' }
$tools = Join-Path $platform 'build-tools/35.0.1'
$cache = $env:GRADLE_USER_HOME
if (!$cache) { $cache = Join-Path $HOME '.gradle' }
$profile = Join-Path $workDir 'upgrade-home'
if (!(Test-Path -LiteralPath $profile)) { New-Item -ItemType Directory -Path $profile | Out-Null }
if (((Get-Item -LiteralPath $profile).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Test-Path -LiteralPath "$profile/.secrets") -or (Test-Path -LiteralPath "$profile/.android" -PathType Leaf)) {
    throw 'Unexpected signing profile.'
}
$current = $Version -eq 'current'
if ($current) {
    if (!(Test-Path -LiteralPath "$root/qa-report/android-local/res/xml/qa_network.xml") -or
        (Test-Path -LiteralPath "$root/keystore.properties")) { throw 'Check QA environment.' }
    $src = $root
    New-Item -ItemType Directory -Path $outDir | Out-Null
    $build = Join-Path $outDir 'build'
} else {
    $fixture = Join-Path $root 'app/src/qaLegacy'
    if (!(Test-Path -LiteralPath "$fixture/java/com/anipulse/app/QaLegacySeed.kt")) {
        throw 'Missing legacy test fixture.'
    }
    $src = $outDir
    $build = Join-Path $src 'app/build'
    $code = @{ '1.2.1'=37; '1.2.7'=43; '1.2.8'=44; '1.2.13'=49 }[$Version]
    & git -C $root archive --format=zip "--output=$src.zip" $commits[$Version] -- app/src/main app/src/direct app/src/rustore app/build.gradle.kts app/proguard-rules.pro build.gradle.kts settings.gradle.kts gradle/libs.versions.toml
    if ($LASTEXITCODE) { throw 'git archive failed.' }
    Expand-Archive -LiteralPath "$src.zip" -DestinationPath $src
    if ($CompatUi37) {
        # Только в копии 37. Версии Room, SQLCipher, Hilt и код приложения остаются прежними.
        $catalog = Join-Path $src 'gradle/libs.versions.toml'
        $bom = 'composeBom = "2024.12.01"'
        $text = [IO.File]::ReadAllText($catalog)
        if (!$text.Contains($bom)) { throw 'Unexpected Compose version.' }
        [IO.File]::WriteAllText($catalog, $text.Replace($bom, 'composeBom = "2025.05.00"'))
    }
    Copy-Item -LiteralPath $fixture -Destination "$src/app/src/debug" -Recurse
    Set-Content -LiteralPath "$src/gradle.properties" -Encoding ascii -Value @(
        'android.useAndroidX=true', 'android.nonTransitiveRClass=true',
        'org.gradle.jvmargs=-Xmx3g -Dfile.encoding=UTF-8'
    )
}
$init = Join-Path $outDir 'qa.gradle'
Set-Content -LiteralPath $init -Encoding ascii -Value @'
gradle.beforeProject { p ->
    if (p.path == ":app") {
        assert new File(System.getProperty("user.home")).canonicalFile == new File(System.getenv("QA_JAVA_HOME_DIR")).canonicalFile
        p.layout.buildDirectory.set(new File(System.getenv("QA_APK_TEMP_BUILD")))
        if (p.hasProperty("qaCompatUi37")) {
            // Старая сборка объявляла media3-session без обращений к нему в исходниках.
            p.configurations.matching { it.name.endsWith('DebugCompileClasspath') ||
                it.name.endsWith('DebugRuntimeClasspath') }.configureEach {
                exclude group: "androidx.media3", module: "media3-session"
                resolutionStrategy.force("com.google.guava:guava:33.7.2-android")
            }
        }
        if (!p.hasProperty("aniPulseQa")) {
            p.pluginManager.withPlugin("com.android.application") {
                p.androidComponents.finalizeDsl { config ->
                    config.buildTypes.getByName("debug").applicationIdSuffix = ".qa"
                }
            }
        }
    }
}
'@
# У Gradle остаётся локальный кэш зависимостей. Для обеих сторон проверки
# отдельный пользовательский каталог и общая временная отладочная подпись.
$java = @('--offline', '--max-workers=1', '-Dkotlin.daemon.jvm.options=-Xmx2048m',
          '-g', $cache, "-Duser.home=$profile", '-I', $init)
if ($current) { $java += '-PaniPulseQa=true' }
if ($CompatUi37) { $java += '-PqaCompatUi37=true' }
$overrides = @{
    TEMP=$workDir; TMP=$workDir; TMPDIR=$workDir; QA_OFFLINE='1'
    QA_JAVA_HOME_DIR=$profile; QA_APK_TEMP_BUILD=$build
    ANDROID_USER_HOME=(Join-Path $profile '.android'); ANIPULSE_KEYSTORE_PROPS=$null
}
$previous = @{}
Push-Location -LiteralPath $src
try {
    foreach ($key in $overrides.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $overrides[$key])
    }
    $out = & $wrapper @java $task 2>&1
    if ($LASTEXITCODE) {
        $out | ForEach-Object { $_.ToString() } | Where-Object { $_ -match '^e: .*QaLegacy\w+\.kt:\d+|^> Task .* FAILED|^\* What went wrong|^Could not resolve |^Execution failed for task|^Assertion failed' } | Select-Object -First 8
        throw 'Offline build failed.'
    }
} finally {
    try { & $wrapper --offline -g $cache --stop | Out-Null } finally {
        foreach ($key in $previous.Keys) {
            [Environment]::SetEnvironmentVariable($key, $previous[$key])
        }
        Pop-Location
    }
}
$apks = @(Get-ChildItem -LiteralPath "$build/outputs/apk/$Flavor/debug" -File -Filter '*.apk')
if ($apks.Count -ne 1) { throw 'Expected one QA APK.' }
$apk = $apks[0].FullName
$meta = & "$tools/aapt.exe" dump badging $apk
if ($LASTEXITCODE -or !($meta -match "^package: name='com\.anipulse\.app\.qa' ") -or
    !($meta -match '^application-debuggable')) { throw 'Unexpected QA package.' }
if (!$current -and (($meta -match "name='android.permission.INTERNET'") -or
    !($meta -match "^package: .*versionCode='$code' versionName='$([regex]::Escape($Version))'"))) {
    throw 'Unexpected legacy package.'
}
$xml = & "$tools/aapt.exe" dump xmltree $apk AndroidManifest.xml
$instrument = if ($current) { 'QaMigration' } else { 'QaLegacySeed' }
if ($LASTEXITCODE -or !($xml -match 'targetPackage.+="com\.anipulse\.app\.qa"') -or
    !($xml -match ('="com\.anipulse\.app\.' + $instrument + '"'))) { throw 'Unexpected instrumentation.' }
$sign = & "$tools/apksigner.bat" verify --print-certs $apk
if ($LASTEXITCODE -or !($sign -match 'CN=Android Debug')) { throw 'Unexpected signing certificate.' }
Write-Output "Legacy QA $Version $Flavor ready (CompatUi37=$($CompatUi37.IsPresent))"
