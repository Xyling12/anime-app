import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
}

// Подпись release-сборки: keystore.properties — локальный, не в git (см. .gitignore).
// Если файла нет (например, у другого разработчика при сборке из публичных исходников),
// release просто соберётся неподписанным — сборка не падает.
val keystoreProperties = Properties()
val keystorePropertiesFile = listOfNotNull(
    System.getenv("ANIPULSE_KEYSTORE_PROPS")?.takeIf { it.isNotBlank() }?.let(::File),
    File(System.getProperty("user.home"), ".secrets/anipulse/keystore.properties"),
    rootProject.file("keystore.properties"),
).firstOrNull { it.exists() } ?: rootProject.file("keystore.properties")
val hasSigningConfig = keystorePropertiesFile.exists()
if (hasSigningConfig) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}

val localQa = providers.gradleProperty("aniPulseQa").orNull == "true"

val localBenchmark = providers.gradleProperty("aniPulseBenchmark").orNull == "true"
require(!localBenchmark || !localQa) { "Выберите один режим QA" }

android {
    namespace = "com.anipulse.app"
    compileSdk = 35
    buildToolsVersion = "35.0.1"

    defaultConfig {
        applicationId = "com.anipulse.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 49
        versionName = "1.2.13"

        ndk {
            // Нативные библиотеки SQLCipher весят ~5 МБ на каждую архитектуру. x86 и x86_64
            // встречаются только в эмуляторах и единичных Chromebook'ах — на них уходило
            // 11 МБ из 24 МБ APK, которые ни один телефон не использует.
            //
            // Отладочные сборки фильтр не трогает (см. ниже), иначе приложение перестало бы
            // ставиться на эмулятор.
            abiFilters += listOf("armeabi-v7a", "arm64-v8a")
        }
    }

    flavorDimensions += "dist"
    productFlavors {
        create("rustore") {
            dimension = "dist"
            // Сборка для магазина RuStore: самообновление по воздуху отключено.
            buildConfigField("boolean", "ENABLE_OTA", "false")
        }
        create("direct") {
            dimension = "dist"
            // Прямая сборка с сайта: проверяет новые версии через /alapi/app-version.
            buildConfigField("boolean", "ENABLE_OTA", "true")
        }
    }

    signingConfigs {
        if (hasSigningConfig) {
            create("release") {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
                enableV1Signing = false
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (hasSigningConfig) {
                signingConfig = signingConfigs.getByName("release")
            }

            // SHA-256 сертификата подписи для проверки целостности на старте (см. AppIntegrity).
            // Значение берётся из keystore.properties и в git не попадает. Если его нет,
            // проверка выключается: иначе сборка из публичных исходников не запускалась бы.
            //
            // Строка формата "AA:BB:...", как её печатает keytool -list -v.
            val expectedFingerprint = keystoreProperties.getProperty("releaseCertSha256").orEmpty()
            if (hasSigningConfig) {
                require(expectedFingerprint.matches(Regex("^[0-9A-Fa-f:]{64,95}$"))) {
                    "releaseCertSha256 missing or invalid in keystore.properties"
                }
            }
            buildConfigField("String", "RELEASE_CERT_SHA256", "\"$expectedFingerprint\"")
        }
        debug {
            if (localQa) applicationIdSuffix = ".qa"
            // Поле должно существовать во всех вариантах, иначе BuildConfig не скомпилируется.
            // Пустая строка = проверка целостности отключена (отладочная подпись своя у каждого).
            buildConfigField("String", "RELEASE_CERT_SHA256", "\"\"")
            // Возвращаем x86-архитектуры: эмуляторы почти всегда x86_64, и без них
            // отладочная сборка на них не запустится.
            ndk { abiFilters += listOf("x86", "x86_64") }
        }
        if (localBenchmark) {
            create("benchmark") {
                initWith(getByName("release"))
                matchingFallbacks += "release"
                applicationIdSuffix = ".qa"
                isDebuggable = false

                // Настоящая проверка подписи, но только локальный сертификат тестового пакета.
                val localSigning = signingConfigs.getByName("debug")
                signingConfig = localSigning
                val store = requireNotNull(localSigning.storeFile)
                require(store.isFile) { "Сначала соберите локальный Direct Debug QA" }
                val certificate = KeyStore.getInstance(store, localSigning.storePassword!!.toCharArray())
                    .getCertificate(localSigning.keyAlias).encoded
                val fingerprint = MessageDigest.getInstance("SHA-256").digest(certificate)
                    .joinToString(":") { "%02X".format(it) }
                buildConfigField("String", "RELEASE_CERT_SHA256", "\"$fingerprint\"")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    if (localQa) {
        sourceSets.getByName("debug") {
            manifest.srcFile("src/qa/AndroidManifest.xml")
            java.srcDir("src/qa/java")
            res.srcDir(rootProject.file("qa-report/android-local/res"))
        }
    }

    if (localBenchmark) {
        sourceSets.getByName("benchmark").res.srcDir(rootProject.file("qa-report/android-local/res"))
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

if (localBenchmark) {
    androidComponents.beforeVariants(androidComponents.selector().withBuildType("benchmark")) {
        it.enable = it.productFlavors.contains("dist" to "direct")
    }
}

base {
    archivesName.set("AniPulse-${android.defaultConfig.versionName}")
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.navigation.compose)

    implementation(libs.retrofit)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.retrofit.kotlinx.converter)
    implementation(libs.coil.compose)

    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)

    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    implementation(libs.media3.exoplayer)
    implementation(libs.media3.exoplayer.hls)
    implementation(libs.media3.ui)

    implementation(libs.work.runtime)

    implementation(libs.androidx.security.crypto)
    // Шифрование локальной базы. Тянет нативные библиотеки на все ABI (~4 МБ к APK) —
    // цена за то, что история просмотра не читается с устройства в открытом виде.
    implementation(libs.sqlcipher)
    implementation(libs.androidx.sqlite)
    implementation(libs.androidx.core.splashscreen)
    "rustoreImplementation"(libs.rustore.review)
    "rustoreImplementation"(libs.rustore.appupdate)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}
