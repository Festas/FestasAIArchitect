plugins {
    java
}

group = "com.festas.ai"
version = "0.1.0-SNAPSHOT"

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(
            providers.gradleProperty("paperJavaVersion").orElse("25").get().toInt()
        )
    }
}

// The descriptor names a future entrypoint; this scaffold must not be installed as a plugin.
tasks.jar {
    exclude("paper-plugin.yml")
}
