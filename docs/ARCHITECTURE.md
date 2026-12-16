# Architektur-Zielbild

> Zielarchitektur mit Read-only-Bridge, Offline-Blueprint-Pipeline, deterministischem Verifier und isolierten Planner-/Executor-APIs. Der Bot-Client bietet Login/Reconnect, natürliche Idle-Präsenz, tool-freien Chat und SQLite-Gedächtnis. Planner und Test-Executor sind nicht mit Chat, Modell oder Produktionsaufträgen zur automatischen Bauausführung verbunden. Produktiver Baubetrieb ist nicht implementiert; vor jeder Live-Ausführung ist der echte Velocity-/Paper-26.2-Integrationstest erforderlich.

## Topologie und Vertrauensgrenzen

```mermaid
flowchart LR
  P[Spieler] -->|Minecraft| V[Velocity: mc.festas-builds.com]
  subgraph Hetzner["Hetzner – bestehendes Minecraft-Setup"]
    V -->|Modern Forwarding| S[Paper 26.2: survival]
    V --> L[lobby / weitere Backends]
    S --- B[Read-only Paper Bridge]
    B <-->|intern: festas:ai:rpc:*| R[(bestehendes Redis)]
    W[Website/API] -->|nur öffentlicher Status| R
  end
  subgraph AI["eigener Compose-Stack, internes Netzwerk"]
    M[Mineflayer Bot] -->|authentifizierter Spieler, 1.21.4| V
    M <--> D[(SQLite Volume)]
    C[City Planner] <--> D
    F[Verifier] <--> D
    C <--> R
    M <--> R
    F <--> R
  end
  C --> A[LLM Provider Adapter]
  M --> A
  F --> A
```

Das Infrastruktur-Repository bleibt Eigentümer von Velocity, Backends, Redis und Website. Keine direkten öffentlichen Paper-, Redis-, HTTP- oder WebSocket-Ports durch diesen Stack. Das externe Docker-Netzwerk und ein dedizierter Redis-Account sind vom Betreiber bereitzustellen; `redis` in der Beispiel-URL muss dort tatsächlich auflösbar sein. Bei getrennten Compose-Netzen die bestehende Redis-Instanz explizit und ausschließlich intern anbinden. Authentifizierung/TLS je nach Netzwerkgrenze siehe Sicherheitsdokument. JSON-Export alternativ nur atomar in ein ausdrücklich freigegebenes Verzeichnis; kein Webserver im Agenten.

Der Account verbindet sich regulär mit Velocity und wechselt gegebenenfalls über einen serverseitig erlaubten Proxy-Mechanismus auf `survival`; niemals direkt in ein Backend mit umgangenem Forwarding. Die Mineflayer-Option ist explizit `version: process.env.MC_BOT_PROTOCOL_VERSION ?? '1.21.4'`. Auf dem Netzwerk müssen ViaVersion **und** ViaBackwards diese Kombination tatsächlich unterstützen; 26.2-Protokollbesonderheiten und Übersetzung von Chunks, Inventar und Interaktionen sind vor Inbetriebnahme end-to-end zu testen. Keine behauptete Kompatibilitätsgarantie.

## Entkoppelte Komponenten

| Modul | Verantwortung | Darf nicht |
|---|---|---|
| `plugins/paper-ai-bridge` | Implementiert: Bounding-Box-begrenzte Terrain-/Volumen-Snapshots und Claim-Abfragen; immutable `ChunkSnapshot` main-thread in begrenzten Tick-Batches, Verarbeitung/Redis async | Blöcke, Entities oder Inventare ändern, Main-Thread mit IO blockieren, Chunks ungeprüft laden |
| `packages/bot-client` | Meilenstein 1: Verbindung/Reconnect, Blick-Idle, begrenztes sicheres Auftauchen und read-only Präsenz an einem aktiven Testauftrag; isolierter Chat und lokale SQLite-Daten. Meilenstein 3: explizit freigegebene Testaufträge mit Pathfinder, Inventar/Depot, sicheren Gerüsten und durablem Soll/Ist-Checkpointing | Chat-/LLM-Ausgaben oder ungeprüfte Jobs ausführen, Produktionsaufträge annehmen, Schutzgrenzen umgehen oder den Testmodus automatisch aktivieren; Präsenz-Pathfinder darf weder abbauen noch platzieren |
| `packages/city-planner` | Offline-Blueprint-Pipeline und isolierter Planner mit Karte, Chronik und registrierter Template-/Standortwahl | einzelne Voxel frei durch das Modell erfinden oder unvalidierte Jobs freigeben |
| `packages/verifier` | deterministischer Preflight, Weg/Fundament und Post-Build-Kritik/Repair | LLM-Ergebnis ohne erneuten vollständigen Preflight ausführen |
| `packages/shared` | versionierte Zod-/TS-Schemas, pure Typen und Provider-Verträge | Credentials, privilegierte Tools oder implizite Kompatibilität verstecken |

Die Bridge verwendet `paper-plugin.yml` mit konfigurierbarer Java-Toolchain und einen kleinen TLS-fähigen RESP-Client ohne zusätzliche Redis-Library. Der interne `ClaimProtectionAdapter`-Servicevertrag v2 ist je Schutzsystem eindeutig, prüft die installierte Plugin-Version und wertet die konfigurierte Bot-UUID aus. Lands 8.1.x und WorldGuard 7.0.x haben optionale, read-only Provider gegen die offiziellen APIs; beide werden nur bei aktiviertem Plugin geladen. Der Versionsnachweis aus dem Survival-Serverlog im Provider-Issue nennt Paper `26.2-112-c9e894d`, Lands `v8.1.0`, WorldGuard `v7.0.18+2392-fa605e6` und WorldEdit `v2.15.4-SNAPSHOT-1370+dd6a724`. GriefPrevention und HuskClaims werden weiterhin erkannt, benötigen aber ebenfalls einen kompatiblen Provider, bevor sie eine Freigabe erteilen können. Jeder erkannte Schutz muss genau einen aktiven, kompatiblen Adapter besitzen. `unknown` hat Vorrang, sobald irgendeine erkannte Prüfung fehlt oder unbestimmt ist; andernfalls ergibt eine Ablehnung `protected`, und nur vollständige Zustimmung ergibt `allowed`. Der bounds-only-Fall ist nur zulässig, wenn kein unterstütztes Schutz-Plugin installiert und `claimProtection.required` nicht gesetzt ist. Registrierungen, Plugin-Versionen und Adapterrevisionen bilden zusammen die Snapshot-Revision; eine Änderung während der Aufnahme verwirft den Snapshot. Die Prüfung bleibt read-only und läuft auf dem Main-Thread. Die Versionszeilen sind belegt, ersetzen aber nicht den noch erforderlichen isolierten Integrationstest gegen genau diese installierten Builds; bis dahin bleibt die Freigabe gesperrt, sobald ein Adapter `unknown` liefert.

Die konkreten Provider unterstützen Lands 8.1.x und WorldGuard 7.0.x; alle anderen Versionen oder fehlenden Abhängigkeiten bleiben `unknown`. Für den im Survival-Serverlog belegten Stack ist noch kein isolierter Host-Integrationstest dokumentiert. Bis dieser gegen die genannten Paper-/Lands-/WorldGuard-/WorldEdit-Builds erfolgreich ist, bleibt die Produktivfreigabe gesperrt. Bounds gelten immer zusätzlich.

## Dual Loop und physische Ausführung

```mermaid
flowchart TD
  Chat[Spielerchat untrusted] --> S1[System 1: Chat ohne Tools]
  S1 --> Suggest[(player_suggestions)]
  Timer[20–30 min / Abschluss] --> S2[System 2: Karte + Chronik + Vorschläge]
  Suggest --> S2
  S2 --> Choice[Template, Anker, Rotation, Palette]
  Choice --> Pre[deterministischer Preflight]
  Pre -->|Report| S2
  Pre -->|freigegeben| Q[(Bauauftrag + Checkpoints)]
  Q --> Bot[physischer Survival-Bot]
  Bot --> Post[Vision-Critic]
  Post -->|Repair max. 2, erneut Preflight| Pre
  Post -->|Abschluss oder Eskalation| Chronicle[(Chronik)]
```

`LLMProvider` bietet derzeit den tool-freien Textvertrag `generateText(request)`; Vision bleibt Folgearbeit. Neben Gemini stehen isolierte OpenAI- und Anthropic-Adapter und ein Budget-Gateway zur Verfügung. Gemini-Reasoning ist im Gateway derzeit gesperrt: Google beschreibt das [Thinking-Budget als Soft Limit](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking); eine harte Obergrenze für eine Worst-Case-Reservierung ist nicht belegt. Der Chat erlaubt mit Gemini-Key nur `gemini-2.5-flash` und `gemini-2.5-flash-lite` und fordert `thinkingBudget: 0` an. Planner-Aufrufe müssen das Gateway mit demselben SQLite-Kostenledger und denselben Tageslimits wie der Chat verwenden; der Chat reserviert weiterhin direkt im Ledger. Die Annahmen zu Input-Framing und Providerlimits müssen vor Live-Einsatz überprüft und durch Provider-Spending-Caps ergänzt werden. Modellnamen und Preise müssen Betreiber-seitig geprüft werden. Der Chat hat keine Minecraft-Tools.

Der Executor benutzt Mineflayer/Pathfinder und normale Survival-Spielerinteraktionen (Blick, Reichweite, Armbewegung, realistische Rate, Werkzeuge, Stuck-Detection). Die isolierte Test-API akzeptiert ausschließlich `HYBRID_DEPOT`-Jobs, deren Job-ID und Plan-Hash in einer vertrauenswürdigen Testfreigabe stehen; es gibt keinen Chat-/LLM-Aufrufpfad und keine Produktionsaktivierung. Explizit erlaubte Lagerkisten werden physisch geöffnet. Für Höhen über vier Blöcken müssen sichere temporäre Gerüste im Plan enthalten, serverseitig gebounds-/claim-geprüft und in umgekehrter Reihenfolge abgebaut werden. Pathfinder darf weder Blöcke abbauen noch Gerüste setzen und muss einen auf Job-Bounds begrenzten, claim-geprüften Weg ohne Änderungsaktionen finden. `FULL_SURVIVAL` ist nur eine zukünftige Übergabe der Materialbedarfsliste an Gathering; kein automatischer Fallback. Vor jeder Blockaktion und jedem Weg werden aktuelle Read-only-Snapshots und Claims geprüft. Der SQLite-Executor hält einen zeitlich begrenzten Lease mit monotonem Fencing-Token; Aktionen werden vor dem Senden als `intent` und erst nach beobachteter Serverbestätigung als `confirmed` gespeichert. Nach Crash werden Soll-/Ist-/Vorzustand abgeglichen; nur identischer Vorzustand darf erneut agieren, Konflikte pausieren. Exakt-einmalige Netzwerkaktionen sind nicht garantiert. Die API ist nicht durch `startBotClient` aktiviert, und reale Minecraft-/ViaBackwards-Interaktionen bleiben ungetestet.

## Verifier-Pipeline

Meilenstein 3a liefert ausschließlich lokale Blueprint-Daten und berechnet eine Platzierreihenfolge relativ zu explizit übergebenen Trägerblöcken. Die Kompatibilitätsprüfung verwendet die statische Java-1.21.4-Registry, keine Live-Übersetzung. Ein `BuildSequence`-Resultat bescheinigt weder Erreichbarkeit noch Claims, aktuelle Weltzustände, konkrete Survival-Interaktionen oder Paper-/ViaBackwards-Kompatibilität.

```mermaid
flowchart LR
  T[Template + Rotation + Palette] --> V[Terrain- und Claim-Snapshot]
  V --> B[Bounds / Verbote / Kollision]
  B --> G[Fundamente / begrenztes Grading]
  G --> A[A* zu jeder Außentür + Weg]
  A --> I[Material inklusive Gerüst / Weg]
  I -->|atomar freigeben| X[Executor]
  X --> P[2–3 erreichbare Aussichtspunkte]
  P --> H[headless prismarine-viewer + Canvas/Playwright PNG]
  H --> L[Vision-LLM]
  L -->|validierter Repair-Vorschlag| B
```

Alle generierten Fundamente, Stützmauern, Wege und temporären Gerüste sind Teil des geprüften Plans, Materialbedarfs und der Schutzprüfung. Vor jeder Aktion erneut auf aktuelle Bounds/Claims und erwarteten Blockzustand prüfen; bei Änderung oder veraltetem Snapshot anhalten und neu planen. Kein Nachladen beliebiger Chunks. Eine Freigabe bindet Snapshot-/Claim-Version, Template-Hash und Plan-Hash; sie ist kurzlebig und nicht übertragbar. A* berücksichtigt Gehfähigkeit, sichere Höhenwechsel, Wasser und keine unbekannten Zellen. Bei fehlendem Weg, Material oder Snapshot: strukturierter Fehler statt unsicherer Teilbau.

Nach bestätigtem Abschluss werden sichere Aussichtspunkte deterministisch gewählt und physisch angelaufen. Viewer-Rendering, Bildinhalt, Datenschutz und tatsächliche 26.2-Übersetzung müssen integrationstestbar sein; eine simulierte Ansicht ist kein Beweis des tatsächlichen Erscheinungsbilds. Der Critic meldet Score und begrenzte Mängel, kein direkt ausführbares Voxelprogramm. Reparaturen höchstens zweimal pro Ursprungsprojekt, jeweils deterministisch erzeugt und vollständig neu geprüft; danach pausieren und melden.

## Zustand und Betriebsmodell

SQLite im persistenten Volume ist die lokale Quelle für Aufträge, Blockstatus, Gesprächsreferenzen und Chronik; Redis ist flüchtiger Transport/Cache, nicht die alleinige dauerhafte Queue. Ein einzelner aktiver Executor hält einen zeitlich begrenzten, fencing-fähigen Lease; SQLite-Transaktionen und idempotente IDs schützen Wiederholungen. MariaDB/MySQL ist eine spätere Adapter-Option mit gleichen Semantiken, kein zweiter gleichzeitiger Writer. Öffentlicher Status ist eine gesonderte, datensparsame Projektion; kein Redis-Rohzugriff der Website auf private Schlüssel.

Das Compose-Profil `scaffold` bleibt ein Platzhalter; das getrennte Profil `bot` startet den Meilenstein-1-Client mit persistentem `/data`-Volume und ohne veröffentlichte Ports. Persistente Volumes müssen vor Betrieb für den nichtprivilegierten Container beschreibbar provisioniert werden. Deployment benötigt später explizite Freigabe, Secret-Verwaltung, Backup/Restore, Versions-Pinning, Rollback und externe Überwachung; der Workflow aktiviert es nicht automatisch.
