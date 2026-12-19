# Architektur-Zielbild der isolierten Meilensteine

> **Produktiver Siedlungsloop:** [Unleashed World-Builder v2](../ARCHITECTURE_UNLEASHED.md)
> beschreibt die laufenden Module, die getrennten Gemini-Budgets, die Paper-Bridge ab 0.3
> und die Unterschiede zum ursprünglichen Zielbild unten. Betriebsanleitung:
> [Hetzner](CHAT_PILOT_RUNBOOK.md). Die Test-Executor-API ist nicht der Siedlungsloop.

> Zielarchitektur mit Read-only-Snapshot-/Claim-RPCs und einem eng begrenzten, verifier-gesteuerten Paper-Schreibpfad, Offline-Blueprint-Pipeline und isolierten Planner-/Executor-APIs. Der Bot-Client bietet Login/Reconnect, natürliche Idle-Präsenz, tool-freien Chat und SQLite-Gedächtnis. Planner und Test-Executor sind nicht mit Chat oder Modell direkt zur Bauausführung verbunden. Der Bridge-Schreibpfad ist standardmäßig deaktiviert; vor einer Live-Freigabe ist der echte Velocity-/Paper-26.2-Integrationstest erforderlich.

## Topologie und Vertrauensgrenzen

```mermaid
flowchart LR
  P[Spieler] -->|Minecraft| V[Velocity: mc.festas-builds.com]
  subgraph Hetzner["Hetzner – bestehendes Minecraft-Setup"]
    V -->|Modern Forwarding| S[Paper 26.2: survival]
    V --> L[lobby / weitere Backends]
    S --- B[Paper Bridge: read RPC + gated build.apply]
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
| `plugins/paper-ai-bridge` | Bounding-Box-begrenzte Terrain-/Volumen-Snapshots und Claim-Abfragen; zusätzlich opt-in `build.apply`/`build.undo` über Paper-API, mit serverseitigen `architect.zone`-/Claim-/Material-/Spieler-/Chunk-Prüfungen, TPS-Batches und durablem Undo-Journal; der Bulk-Pfad `build.stamp` für Gigabuild-Kacheln (ohne Undo-Journal, Zeitbudget nach MSPT) und die Survey-Familie `world.*` (Regionsliste, Grobkarte, Säulen, Chunky-Vorerzeugung) | Read-RPCs verändern; Entities/Inventare bewegen oder ändern; Main-Thread mit Redis-/Journal-I/O blockieren; Chunks ungeprüft laden; unbekannte Claims freigeben; `world.*` Blöcke setzen lassen |
| `packages/bot-client` | Meilenstein 1: Verbindung/Reconnect, Blick-Idle, begrenztes sicheres Auftauchen und read-only Präsenz an einem aktiven Testauftrag; isolierter Chat und lokale SQLite-Daten. Meilenstein 3: explizit freigegebene Testaufträge mit Pathfinder, Inventar/Depot, sicheren Gerüsten und durablem Soll/Ist-Checkpointing | Chat-/LLM-Ausgaben oder ungeprüfte Jobs ausführen, Produktionsaufträge annehmen, Schutzgrenzen umgehen oder den Testmodus automatisch aktivieren; Präsenz-Pathfinder darf weder abbauen noch platzieren |
| `packages/city-planner` | Offline-Blueprint-Pipeline und isolierter Planner mit Karte, Chronik und registrierter Template-/Standortwahl | einzelne Voxel frei durch das Modell erfinden oder unvalidierte Jobs freigeben |
| `packages/verifier` | deterministischer Preflight, Weg/Fundament und Post-Build-Kritik/Repair | LLM-Ergebnis ohne erneuten vollständigen Preflight ausführen |
| `packages/shared` | versionierte Zod-/TS-Schemas, pure Typen und Provider-Verträge | Credentials, privilegierte Tools oder implizite Kompatibilität verstecken |

Die Bridge verwendet `paper-plugin.yml` mit konfigurierbarer Java-Toolchain und einen kleinen TLS-fähigen RESP-Client ohne zusätzliche Redis-Library. Der interne `ClaimProtectionAdapter`-Servicevertrag v2 ist je Schutzsystem eindeutig, prüft die installierte Plugin-Version und wertet die konfigurierte Bot-UUID aus. Lands 8.1.x und WorldGuard 7.0.x haben optionale, read-only Provider gegen die offiziellen APIs; beide werden nur bei aktiviertem Plugin geladen. Der Versionsnachweis aus dem Survival-Serverlog im Provider-Issue nennt Paper `26.2-112-c9e894d`, Lands `v8.1.0`, WorldGuard `v7.0.18+2392-fa605e6` und WorldEdit `v2.15.4-SNAPSHOT-1370+dd6a724`. GriefPrevention und HuskClaims werden weiterhin erkannt, benötigen aber ebenfalls einen kompatiblen Provider, bevor sie eine Freigabe erteilen können. Jeder erkannte Schutz muss genau einen aktiven, kompatiblen Adapter besitzen. `unknown` hat Vorrang, sobald irgendeine erkannte Prüfung fehlt oder unbestimmt ist; andernfalls ergibt eine Ablehnung `protected`, und nur vollständige Zustimmung ergibt `allowed`. Der bounds-only-Fall ist nur zulässig, wenn kein unterstütztes Schutz-Plugin installiert und `claimProtection.required` nicht gesetzt ist. Registrierungen, Plugin-Versionen und Adapterrevisionen bilden zusammen die Snapshot-Revision; eine Änderung während der Aufnahme verwirft den Snapshot. Claim-Aufnahmen und Read-RPCs bleiben read-only und laufen auf dem Main-Thread. Für `build.apply` werden Blockzustände ausschließlich in bounded Main-Thread-Batches geprüft/gesetzt; Journal-I/O und Redis bleiben asynchron. Die Versionen ersetzen nicht den noch erforderlichen isolierten Integrationstest gegen genau diese Builds; bis dahin bleibt die Produktivfreigabe gesperrt.

Die konkreten Provider unterstützen Lands 8.1.x und WorldGuard 7.0.x; alle anderen Versionen oder fehlenden Abhängigkeiten bleiben `unknown`. Für den im Survival-Serverlog belegten Stack ist noch kein isolierter Host-Integrationstest dokumentiert. Bis dieser gegen die genannten Paper-/Lands-/WorldGuard-/WorldEdit-Builds erfolgreich ist, bleibt die Produktivfreigabe gesperrt. Bounds gelten immer zusätzlich.

Der Schreibpfad ist standardmäßig mit `build.enabled: false` aus. Er akzeptiert ausschließlich einen versionierten, strukturierten `build.apply`-Auftrag und wird durch `architect.zone` begrenzt (anfänglich identisch zu den Settlement-Bounds). Für den gesamten Auftrag müssen Bounds, Block-Allowlist, Volumen und eindeutige Ziele passen; vor dem ersten Setzen erfolgt ein vollständiger bounded Preflight, danach werden Claims, geladene Chunks, keine Spieler im Zielvolumen und Materialzustände erneut vor jedem Batch geprüft. Nur Claimstatus `allowed` reicht; `unknown`/`protected`, TPS unter 18, ein fremder Blockzustand oder nicht geladener Chunk halten/stoppen fail-closed. Es wird nur in Luft, einen identischen Zustand oder konfiguriertes ersetzbares Naturterrain gesetzt; Containers-/Tile-NBT und Entity-/Inventaränderungen sind ausgeschlossen. Vor jedem Batch wird der genaue Vorzustand erst dauerhaft im plugin-eigenen Journal gesichert, dann wird auf dem Main-Thread mit Paper-API gesetzt. Der Befehl `/architect pause|resume|status|undo <jobId>` erfordert `festas.architect.admin`; Pause bleibt über Neustarts gespeichert. Unvollständige Jobs werden nach Neustart nicht automatisch wiederholt; erst Weltzustand prüfen und explizit undo/recover. Ein LLM, Chat oder Planner darf keine RPC-Aufträge schreiben; ausschließlich der deterministische Verifier-/Freigabepfad darf sie an den Bridge-Client übergeben. Die vorhandene API beweist nicht kryptografisch, dass ein übermittelter `planHash` den Payload bindet; bis zur Integration einer vertrauenswürdigen Freigabe bleibt der interne Redis-Publisher eine geschützte Trust Boundary. Aktuell nimmt der Wire-Vertrag inline Blockzustände an; ein `.schem`-Hash-Verweis ist nicht implementiert.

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
  Q --> Bridge[Paper build.apply]
  Bridge --> Post[Vision-Critic]
  Post -->|Repair max. 2, erneut Preflight| Pre
  Post -->|Abschluss oder Eskalation| Chronicle[(Chronik)]
```

`LLMProvider` bietet derzeit den tool-freien Textvertrag `generateText(request)`; Vision bleibt Folgearbeit. Neben Gemini stehen isolierte OpenAI- und Anthropic-Adapter und ein Budget-Gateway zur Verfügung. Gemini-Reasoning ist im Gateway derzeit gesperrt: Google beschreibt das [Thinking-Budget als Soft Limit](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking); eine harte Obergrenze für eine Worst-Case-Reservierung ist nicht belegt. Der Chat erlaubt mit Gemini-Key nur `gemini-2.5-flash` und `gemini-2.5-flash-lite` und fordert `thinkingBudget: 0` an. Planner-Aufrufe müssen das Gateway mit demselben SQLite-Kostenledger und denselben Tageslimits wie der Chat verwenden; der Chat reserviert weiterhin direkt im Ledger. Die Annahmen zu Input-Framing und Providerlimits müssen vor Live-Einsatz überprüft und durch Provider-Spending-Caps ergänzt werden. Modellnamen und Preise müssen Betreiber-seitig geprüft werden. Der Chat hat keine Minecraft-Tools.

Der Executor benutzt Mineflayer/Pathfinder und normale Survival-Spielerinteraktionen für isolierte Tests. Die isolierte Test-API akzeptiert ausschließlich `HYBRID_DEPOT`-Jobs, deren Job-ID und Plan-Hash in einer vertrauenswürdigen Testfreigabe stehen; sie ist nicht die Produktions-Bauausführung und hat keinen Chat-/LLM-Aufrufpfad. Für produktive Serverblöcke gilt ausschließlich der oben beschriebene Bridge-Schreibpfad. Vor Movement-/Depot-Testaktionen werden aktuelle Read-only-Snapshots und Claims geprüft. Der SQLite-Test-Executor hält einen zeitlich begrenzten Lease mit monotonem Fencing-Token; nach Crash werden Soll-/Ist-/Vorzustand abgeglichen, Konflikte pausieren. Exakt-einmalige Netzwerkaktionen sind nicht garantiert. Die Test-API ist nicht durch `startBotClient` aktiviert; reale Minecraft-/ViaBackwards-Interaktionen bleiben ungetestet.

## Verifier-Pipeline

Der aktive `SettlementLoop` beginnt bei fehlender Siedlung mit einem Site-Survey. Eine maximal 12×12 Blöcke breite
Stichprobe am Bot-Standort liefert Biome, Höhenprofil, Wasseranteil sowie beobachtete oberflächennahe
Holz- und Steinarten. Nur Aggregate ohne Koordinaten gehen an System 2. Der gemeinsame Budget-Ledger
begrenzt auch diesen Aufruf; das Charter liefert Formparameter und Materialhierarchien statt
Voxelkoordinaten. Es wird in SQLite gespeichert und steht dem Chat als beschreibender Kontext zur Verfügung.
Der Planer wählt benachbarte Parzellen, Geländeviertel und Bauzwecke anhand des Siedlungsstands.
Vor der Synthese prüft er Katalogqualität und Abstand. Aus einem begrenzten `BuildingRecipe` entstehen
lokal ein statisch geprüfter Sponge-v2-Bauplan und ein standortbezogener Auftrag mit Fundament,
Dachzugang, Straßen und Leuchte. Die Survival-Queue vergleicht den Auftrag bei jedem Schritt mit
der Welt. Nach dem Bau bewertet sie fünf orthografische Materialansichten aus dem Volumen-Snapshot;
das ist kein Screenshot und keine Bewertung durch ein Vision-LLM.

Meilenstein 3a liefert ausschließlich lokale Blueprint-Daten und berechnet eine Platzierreihenfolge relativ zu explizit übergebenen Trägerblöcken. Die Kompatibilitätsprüfung verwendet die statische Java-1.21.4-Registry, keine Live-Übersetzung. Ein `BuildSequence`-Resultat bescheinigt weder Erreichbarkeit noch Claims, aktuelle Weltzustände, konkrete Survival-Interaktionen oder Paper-/ViaBackwards-Kompatibilität.

Die Vorlagenbibliothek ergänzt deterministische Generatoren, eine lokale Registry und einen lizenz- und hashgebundenen Import. Operatoren müssen Quelle, Lizenz und Allowlisten vertrauenswürdig konfigurieren; weder eine Registrierung noch ein Stil-Brief bewirkt eine Aktion oder ersetzt den Verifier. Der Verifier fordert derzeit für alle Vorlagen Außentüren und lehnt türlose Varianten ab. Web-Grounding ist nicht implementiert, weil das bestehende Text-Budget-Gateway keine Recherchekosten absichert.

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
