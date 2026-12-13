# FestasAIArchitect

Architektur und **inaktives** Monorepo-Gerüst für einen autonomen Minecraft-Stadtarchitekten. Es gibt noch keinen Bot, keine Bridge und keine ausführbaren Sicherheitskontrollen. Nicht auf einem Server installieren oder unbeaufsichtigt betreiben.

## Lokal

Voraussetzungen: Node.js 22+, npm, Gradle und eine passende Java-Toolchain (für den Plugin-Build standardmäßig 25, mit `-PpaperJavaVersion=...` konfigurierbar).

```sh
npm ci
npm run check
npm run build
gradle -p plugins/paper-ai-bridge build
cp .env.example .env
docker compose --profile scaffold config
```

`.env` enthält nur Beispielwerte; insbesondere müssen Bounds, Redis-Zugriff und Modellnamen vor einer späteren Inbetriebnahme geprüft werden. Der Compose-Dienst im Profil `scaffold` gibt nur eine Meldung aus und beendet sich; es werden keine Ports veröffentlicht. Das externe Docker-Netzwerk muss bei tatsächlichem Start bereits existieren. Das erzeugte Plugin-JAR enthält absichtlich keinen Descriptor und ist nicht installierbar. Der Deploy-Job ist deaktiviert.

Siehe [Architektur](docs/ARCHITECTURE.md), [Datenverträge](docs/DATA_CONTRACTS.md), [Sicherheit und Kosten](docs/SECURITY_AND_COST_CONTROL.md) und [Roadmap](docs/ROADMAP.md).