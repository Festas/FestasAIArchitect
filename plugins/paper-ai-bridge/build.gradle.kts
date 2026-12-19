plugins {
    java
}

group = "com.festas.ai"
version = "0.6.0"

repositories {
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
    maven("https://repo.incredibleplugins.com/releases")
    maven("https://maven.enginehub.org/repo/")
    maven("https://repo.bluecolored.de/releases")
}

val paperVersion = providers.gradleProperty("paperVersion").orElse("26.2.build.112-stable")

val landsApiVersion = "8.0.0"
val worldGuardVersion = "7.0.18"
val worldEditVersion = "7.4.0"
// The API BlueMap 5.23 ships; the live map plugin provides it at runtime.
val blueMapApiVersion = "2.8.0"

dependencies {
    compileOnly("io.papermc.paper:paper-api:${paperVersion.get()}")
    testCompileOnly("io.papermc.paper:paper-api:${paperVersion.get()}")
    // Protection plugins are provided at runtime by the server; keep their
    // transitive Guava/Gson pins off the Paper compile classpath.
    listOf(
        "com.incredibleplugins:lands-api:$landsApiVersion",
        "com.sk89q.worldguard:worldguard-core:$worldGuardVersion",
        "com.sk89q.worldguard:worldguard-bukkit:$worldGuardVersion",
        "com.sk89q.worldedit:worldedit-core:$worldEditVersion",
        "com.sk89q.worldedit:worldedit-bukkit:$worldEditVersion",
        "de.bluecolored:bluemap-api:$blueMapApiVersion"
    ).forEach { coordinate ->
        compileOnly(coordinate) { isTransitive = false }
        testCompileOnly(coordinate) { isTransitive = false }
    }
    // BlueMap's marker API exposes flow-math vectors; BlueMap itself bundles it.
    compileOnly("com.flowpowered:flow-math:1.0.3")
    testCompileOnly("com.flowpowered:flow-math:1.0.3")
}

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(
            providers.gradleProperty("paperJavaVersion").orElse("25").get().toInt()
        )
    }
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
    options.release = providers.gradleProperty("paperJavaVersion").orElse("25").get().toInt()
}

tasks.processResources {
    filteringCharset = "UTF-8"
    filesMatching("paper-plugin.yml") {
        expand(mapOf("version" to project.version))
    }
}

val claimProtectionTest = tasks.register<JavaExec>("claimProtectionTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.ClaimProtectionServiceTest")
}

val claimProtectionProviderTest = tasks.register<JavaExec>("claimProtectionProviderTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.ClaimProtectionProviderTest")
}

val buildSafetyTest = tasks.register<JavaExec>("buildSafetyTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.BuildSafetyTest")
}

val ownershipLedgerTest = tasks.register<JavaExec>("ownershipLedgerTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.OwnershipLedgerTest")
}

val atlasTest = tasks.register<JavaExec>("atlasTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.AtlasTest")
}

val worldMathTest = tasks.register<JavaExec>("worldMathTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.WorldMathTest")
}

val stampDataTest = tasks.register<JavaExec>("stampDataTest") {
    dependsOn(tasks.testClasses)
    classpath = sourceSets["test"].runtimeClasspath + sourceSets["main"].compileClasspath
    mainClass.set("com.festas.ai.bridge.StampDataTest")
}

tasks.named("check") {
    dependsOn(claimProtectionTest, claimProtectionProviderTest, buildSafetyTest, ownershipLedgerTest, atlasTest, worldMathTest, stampDataTest)
}

// Claim tests run through claimProtectionTest; the JUnit test task has nothing to discover.
tasks.test {
    failOnNoDiscoveredTests.set(false)
}
