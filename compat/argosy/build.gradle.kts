plugins {
    kotlin("jvm") version "2.3.20"
    id("com.google.devtools.ksp") version "2.3.7"
}

repositories { mavenCentral() }

val argosy = providers.gradleProperty("argosy").orNull
    ?: error("pass -Pargosy=<Argosy checkout>")
val argosySrc = file("$argosy/app/src/main/kotlin/com/nendo/argosy")
val romm = file("$argosySrc/data/remote/romm")

/**
 * Argosy's interface and models, its library sync's filters with their preferences, and how it reads a
 * disc number from a file name: everything else in its app needs Android. The filter's `Logger` is the
 * one stand-in (`src/main/kotlin`).
 */
val copyArgosy = tasks.register<Sync>("copyArgosy") {
    from(romm) { include("RomMApi.kt", "*Models.kt", "RomMSyncFilter.kt", "RomMSiblingIdentity.kt") }
    from("$argosySrc/data/preferences") { include("SyncFilterPreferences.kt") }
    from("$argosySrc/data/emulator") { include("DiscNames.kt") }
    into(layout.buildDirectory.dir("argosy-src"))
}

kotlin {
    jvmToolchain(17)
    sourceSets["main"].kotlin.srcDir(copyArgosy)
}

dependencies {
    // The versions Argosy's gradle/libs.versions.toml names.
    implementation("com.squareup.retrofit2:retrofit:2.9.0")
    implementation("com.squareup.retrofit2:converter-moshi:2.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.moshi:moshi:1.15.2")
    ksp("com.squareup.moshi:moshi-kotlin-codegen:1.15.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.9.0")
    testImplementation(kotlin("test"))
}

tasks.test {
    useJUnitPlatform()
    systemProperty("compat.url", providers.gradleProperty("url").orNull ?: "")
    testLogging { events("passed", "failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL; showStandardStreams = true }
}
