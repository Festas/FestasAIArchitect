# FestasAIArchitect

Architektur und Monorepo für einen autonomen Minecraft-Stadtarchitekten. Meilenstein 1 implementiert den Mineflayer-Login-/Chat-Client mit lokalem SQLite-Gedächtnis; Paper-Bridge und Bauausführung bleiben inaktiv. Noch nicht produktionsbereit: insbesondere fehlt der echte Velocity-/Paper-26.2-Integrationstest.

## Lokal

Voraussetzungen: Node.js 22+, npm, Gradle und eine passende Java-Toolchain (für den Plugin-Build standardmäßig 25, mit `-PpaperJavaVersion=...` konfigurierbar). Die Bridge kompiliert gegen Paper API `26.2.build.135-stable` (seit Paper 26.1 gilt das Schema `{VERSION}.build.{N}-stable` statt `-R0.1-SNAPSHOT`; Quellen: docs.papermc.io/paper/dev/project-setup, jd.papermc.io/paper/26.2; Java 25; änderbar mit `-PpaperVersion=...`; bewusst gepinnt statt `build.+`, damit Builds reproduzierbar bleiben) und ist Paper-only (`folia-supported: false`). Hinweis: Die Auflösung der API und die Kompilierung wurden in der Entwicklungsumgebung ohne Zugriff auf repo.papermc.io nicht lokal nachgewiesen; maßgeblich ist der CI-Lauf (Java 25), und etwaige durch die echte API aufgedeckte Kompilierungsfehler sind dort zu beheben.

```sh
npm ci
npm run check
npm test
npm run build
gradle -p plugins/paper-ai-bridge build
cp .env.example .env
docker compose --profile scaffold config
```

`.env` enthält nur Beispielwerte; insbesondere müssen Bounds, Redis-Zugriff und Modellnamen vor einer späteren Inbetriebnahme geprüft werden. Der Compose-Dienst im Profil `scaffold` gibt nur eine Meldung aus und beendet sich; es werden keine Ports veröffentlicht. Das externe Docker-Netzwerk muss bei tatsächlichem Start bereits existieren. Paper-Snapshot-/Claim-RPCs bleiben Read-Only; der neue Paper-API-Schreibpfad ist mit `build.enabled: false` standardmäßig deaktiviert und muss vor einer Freigabe isoliert gegen den echten Server- und Claim-Stack getestet werden. Redis muss ausschließlich im privaten Netz erreichbar sein. Ohne registrierten Claim-Service prüft die Bridge nur die Settlement-Bounds; bekannte Claim-Plugins ohne passenden Adapter ergeben `unknown`. Der Deploy-Job ist deaktiviert.

## Erster Microsoft-Login (Meilenstein 1)

Lege ein geschütztes `.env` mit dem dedizierten Microsoft-Konto an (`MC_AUTH=microsoft`, `MC_BOT_PROTOCOL_VERSION=1.21.4`, `AUTH_CACHE_DIR=/data/auth-cache`). Stelle sicher, dass das externe Docker-Netzwerk aus `AI_DOCKER_NETWORK` existiert und Velocity erreichbar ist. Starte dann mit `docker compose --profile bot up --build bot` und bestätige den von `prismarine-auth` im Container-Log ausgegebenen Device-Code nur beim ersten Start. `/data` wird als `architect-data`-Volume dauerhaft gespeichert; dadurch bleibt der Auth-Cache bei Container-Neustarts erhalten. Gib Device-Code, Tokens und Logs mit Login-Daten nicht weiter. Für lokale Offline-Mocks muss zusätzlich ausdrücklich `MC_AUTH=offline` und `MC_ALLOW_OFFLINE_AUTH=true` gesetzt werden; dies ist keine Produktions-Verbindungsart.

Der Bot benutzt das konfigurierte `/server survival`-Routing nach dem Spawn und bestätigt den Wechsel anhand einer Proxy-Statusmeldung. Chat-Antworten benötigen einen Gemini-Key; ersetze `LLM_PRICE_TABLE_VERSION` durch eine eigene Versionskennung und prüfe die Beispielpreise je Million Tokens gegen die aktuelle Provider-Preisliste. Der Bot startet ohne gültige Preisangaben nicht. Die SQLite-Budgetreservierung blockiert bei fehlenden Nutzungsdaten oder erschöpftem Budget fail-closed. Der Meilenstein aktiviert keinerlei Bau- oder Blockinteraktion. Der echte Velocity-/Paper-26.2-Integrationstest bleibt vor einem Produktiveinsatz erforderlich.

Das [Betriebs- und Integrationstest-Runbook](docs/BOT_OPERATIONS.md) beschreibt den sicheren Testaccount-Ablauf einschließlich Auth-Cache, Kostenprüfung, Resourcepack, Routing, Neustarts, Health, Backup und Rollback. Der reale Proxy-/Paper-Test ist hier weiterhin ein offenes Gate.

Siehe [Architektur](docs/ARCHITECTURE.md), [Datenverträge](docs/DATA_CONTRACTS.md), [Sicherheit und Kosten](docs/SECURITY_AND_COST_CONTROL.md) und [Roadmap](docs/ROADMAP.md).
