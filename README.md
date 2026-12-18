# FestasAIArchitect

Der Minecraft-Architekt vermisst Survival, plant zusammenhängende Städte, erzeugt
Bauwerke und Landschaften, baut sie in Phasen und bewertet die beobachteten Ergebnisse.
Die [Architektur von Unleashed v2](ARCHITECTURE_UNLEASHED.md) beschreibt die sieben
Engines, die 23 Seed-Generatoren, die Weltarchive und die Grenzen des Betriebs.

Dieses Repository enthält **Bot und Paper-Plugin**. `FestasMinecraftServer` verwaltet
die produktive Survival-Konfiguration, die Redis-ACLs und die Aktivierung der Bridge.
Der Bot meldet sich mit Microsoft und festem Mineflayer-Protokoll `1.21.4` über
Velocity/ViaVersion/ViaBackwards an. Die Bridge spricht privat über Redis mit dem Bot.

## Lokal prüfen

Node.js 22+, npm, Docker Compose v2 für den Offline-Preflight, Java 25 und Gradle
9.3.1 für das Paper-Plugin (API `26.2.build.112-stable`, kein Folia):

```sh
npm ci
npm run pilot:preflight
gradle -p plugins/paper-ai-bridge build
```

Der Preflight umfasst `npm run check`, `npm test` einschließlich `npm run build`
und die Compose-/Deploy-Vertragstests. Er startet keinen Dienst. Wer nur die sechs
TypeScript-Workspaces braucht, führt `npm run check && npm test` aus.
`.env.example` und `.env.chat-pilot.example` sind keine Produktionskonfiguration.

## Betrieb

`ci-deploy.yml` prüft Branches und veröffentlicht nur den aktuellen `main`-Stand.
Das historische Compose-Projekt `festas-chat-pilot` führt **echte Bauaufträge** aus.
Der Routinebetrieb nutzt ausschließlich `GEMINI_API_KEY_FREE`. `GEMINI_API_KEY`
ist für explizite Meilensteine mit separaten Tagesgrenzen reserviert, nie für
429-Ausweichverkehr. Deployments verlangen beide Schlüssel als getrennte Secrets.
SQLite, Baufortschritt und Microsoft-Cache bleiben auf `/data`.

[Betrieb und Erstanmeldung](docs/CHAT_PILOT_RUNBOOK.md) ·
[IPC und Datenverträge](docs/DATA_CONTRACTS.md) ·
[Kosten und Identität](docs/SECURITY_AND_COST_CONTROL.md) ·
[Isolierte Integrationstests](docs/BOT_OPERATIONS.md) · [Roadmap](docs/ROADMAP.md)
