plugins {
    java
}

group = "com.festas.ai"
version = "0.2.0"

repositories {
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
    maven("https://repo.incredibleplugins.com/releases")
    maven("https://maven.enginehub.org/repo/")
}

val paperVersion = providers.gradleProperty("paperVersion").orElse("26.2.build.112-stable")

dependencies {
    compileOnly("io.papermc.paper:paper-api:${paperVersion.get()}")
    compileOnly("com.incredibleplugins:lands-api:8.1.0")
    compileOnly("com.sk89q.worldguard:worldguard-bukkit:7.0.18")
    compileOnly("com.sk89q.worldedit:worldedit-bukkit:7.4.0")
    testCompileOnly("io.papermc.paper:paper-api:${paperVersion.get()}")
    testCompileOnly("com.incredibleplugins:lands-api:8.1.0")
    testCompileOnly("com.sk89q.worldguard:worldguard-bukkit:7.0.18")
    testCompileOnly("com.sk89q.worldedit:worldedit-bukkit:7.4.0")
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

tasks.named("check") {
    dependsOn(claimProtectionTest, claimProtectionProviderTest)
}

// Claim tests run through claimProtectionTest; the JUnit test task has nothing to discover.
tasks.test {
    failOnNoDiscoveredTests.set(false)
}
