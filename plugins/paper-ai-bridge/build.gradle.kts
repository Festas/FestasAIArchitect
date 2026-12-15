plugins {
    java
}

group = "com.festas.ai"
version = "0.2.0"

repositories {
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
}

val paperVersion = providers.gradleProperty("paperVersion").orElse("26.2.build.135-stable")

dependencies {
    compileOnly("io.papermc.paper:paper-api:${paperVersion.get()}")
    testCompileOnly("io.papermc.paper:paper-api:${paperVersion.get()}")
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

tasks.named("check") {
    dependsOn(claimProtectionTest)
}

// Claim tests run through claimProtectionTest; the JUnit test task has nothing to discover.
tasks.test {
    failOnNoDiscoveredTests.set(false)
}
