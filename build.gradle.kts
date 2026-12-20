plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.ksp) apply false
    alias(libs.plugins.hilt) apply false
}

subprojects {
    configurations.configureEach {
        resolutionStrategy.eachDependency {
            // Закрытие CVE-2026-102554 (HIGH) в транзитивном com.google.guava:guava (Media3 / WorkManager)
            if (requested.group == "com.google.guava" && requested.name == "guava" && requested.version?.endsWith("-android") == true) {
                useVersion("33.7.2-android")
                because("Fix CVE-2026-102554 (HIGH DoS during deserialization)")
            }
        }
    }
}
