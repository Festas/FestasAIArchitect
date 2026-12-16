# Roadmap: sieben kleine Issue-Vorlagen

Jedes Issue ist einzeln prüfbar, auch wenn spätere Issues die angegebenen Verträge/Artefakte vorheriger Meilensteine nutzen. Für isolierte Tests fehlen diese durch Fakes, nicht durch Umgehung von Sicherheitsgrenzen ersetzen. Keine Schätzung einzelner Blockkoordinaten durch ein LLM. Zielzustand und Abnahmekriterien sind verbindlich; Features außerhalb des jeweiligen Issues bleiben aus.

## 1. Velocity-Verbindung und crashsicherer Chat

**Umfang:** Mineflayer-Client mit dediziertem Microsoft-Account, explizitem `version: '1.21.4'` bzw. `MC_BOT_PROTOCOL_VERSION`, Wechsel von Lobby nach Survival, Reconnect mit Backoff/Jitter. SQLite-Start/Migrationen und persistente, spielergebundene kurzlebige Chat-Zusammenfassungen sowie `player_suggestions`. Provider-Interface und Gemini-Flash-Adapter mit zentralem Budget-Gateway; weitere Provider können folgen. Chat ohne Tools, nur freigegebener Kontext. Keine Bauaktionen.

**Akzeptanz:** Isolierte Tests für Version-Pinning, Reconnect, SQLite-Neustart, Spielerspeicher-Trennung, Prompt-Injection, Budget-/Ratenlimit und Secret-Redaktion. Manueller Integrationstest mit dediziertem Testaccount über echten Velocity-Proxy mit ViaVersion/ViaBackwards und Paper 26.2: nach Proxy-Neustart wieder in Survival; nicht davon ausgehen, dass Protokollübersetzung funktioniert, bevor dies belegt ist. Keine Tools oder Serverbefehle aus Chat.

## 2. Read-only Paper-Redis-Bridge

**Umfang:** Paper-Plugin und Runtime-Libraries mit tatsächlich geprüften API-/Java-Versionen; RPC, begrenzte Snapshots und kombinierte, versionsgeprüfte Read-only-`ClaimProtectionAdapter` für konfigurierte Lands/WorldGuard/GriefPrevention/HuskClaims; Bounds immer erzwingen. Serverthread nur für sichere Capture-Operationen, IO asynchron. ACL-/TTL-Verträge implementieren.

**Akzeptanz:** Tests für negative Koordinaten, inklusive Grenzen, fehlende Claims, geladene/ungeladene Chunks, Größen-/Zeitlimits, RPC-Deduplizierung, Snapshot-Konsistenz und Redis-Ausfall. Kombinierte Claims liefern nur dann `allowed`, wenn alle installierten Schutzsysteme für den dedizierten Bot geprüft wurden; fehlende, deaktivierte, versionsfremde oder widersprüchlich-unvollständige Prüfungen bleiben `unknown`. Gemeinsame Bounds-/Payload-Schemas und ein in-memory Bridge-Testadapter decken lokale Node-Tests ab. Die echte Paper-26.2-/Redis-/Lands-/WorldGuard-Integration, Versionsabgleich, Neustart-/Ladefolge- und TPS-Schutzmessung sowie Prüfung auf keinerlei Block-, Inventar- oder Entityänderung bleiben ein Release-Gate. Unverfügbare Pflichtadapter müssen Claims als `unknown` melden.

### 2a. Verifier-gesteuerter Paper build.apply

**Umfang:** Additiver Bridge-RPC v2 für `build.apply` und `build.undo`, mit shared Zod-Verträgen, Redis-Client und In-memory-Fake. Default `architect.zone` entspricht den Settlement-Bounds; konfigurierbare inklusive Grenzen, Volumenlimit Default 64³, explizite Material-Allowlist, Claim-Prüfung (nur `allowed`), TPS-Pausierung, geladene Chunks und Spieler-Exclusion werden serverseitig erzwungen. Der Paper-Main-Thread setzt bounded Batches ausschließlich nach vollständiger Vorprüfung und einem persistent fsync-gesicherten Vorher-Zustands-Journal; Redis, Journal-I/O und Serialisierung laufen asynchron. Persistent `/architect pause|resume|status|undo <jobId>` mit `festas.architect.admin`, Audit und idempotentem Undo. Nur vollständig expandierte, deterministisch verifizierte Template-/Anker-/Rotations-/Paletten-Aufträge dürfen den Pfad aufrufen; Chat/LLM bleiben toolfrei. Keine Welt-/Entity-/Inventaränderung durch den Bot-Account, kein OP/Creative, keine Chat-Befehle. Aktivierung standardmäßig aus. Aktuell werden inline Blockzustände unterstützt; `.schem`-Hash-Verweise bleiben bis zum gehärteten Bibliotheksdecoder nicht verfügbar.

**Akzeptanz:** Java-/Node-Tests für negative und inklusive Bounds, `unknown` Claim ohne Mutation vor dem ersten Block, verbotene Materialien, Pause/Persistenz, exaktes Undo aus dem Journal, Volumenlimit, Rotation und Spieler im Zielvolumen. Redis-Timeout/ACL/TTL und bestehende Read-RPC-v1-Regression bleiben grün. Vor Freigabe echter isolierter Integrationstest mit Paper 26.2, Velocity Modern Forwarding, ViaVersion/ViaBackwards sowie den installierten Claim-Providern; Neustart/Crash vor und nach Blockmutation, TPS-Einbruch und Journal-/Redis-Ausfall prüfen. Keine Produktivaktivierung ohne bestandenen Test.

## 3. Physischer Executor und Lagerhaus

**Umfang:** Nur für explizit freigegebene Testaufträge: Pathfinder, reale Bewegung/Interaktion, Stuck-Detection, Inventar/Werkzeug und physisches Depot (`HYBRID_DEPOT`). Sichere temporäre Gerüste inklusive Abbau. Durable Operationen und Wiederaufnahme; `FULL_SURVIVAL` nur als zukünftiger Gathering-Adapter. Bis Meilenstein 4 nur isolierte Testwelt und expliziter deterministischer Test-Freigabeprüfer, keine produktiven Bauten.

**Akzeptanz:** Fake-World-Tests für unerreichbare Kiste, Materialmangel, verbotene Blöcke, Bounds/Claims, Lease-Verlust, Gerüstabbau und Crash vor/nach Serverbestätigung. Im Integrationstest bewegt und baut der Account physisch, ohne OP/Creative; Wiederaufnahme prüft Soll/Ist statt blind zu wiederholen. Keine Garantie exakt einmaliger Aktionen.

### 3a. Offline-Blueprint-Pipeline (vor dem Executor)

**Umfang:** Sponge `.schem` v2/v3 importieren, Marker in lokale Metadaten überführen, Blockzustände gegen Java 1.21.4 und Verbote prüfen, Materialbedarf und Mehrblockteile bestimmen, Rotation und Materialtausch validieren und eine deterministische trägerabhängige Platzierreihenfolge berechnen. Keine Mineflayer-Motorik, keine Live-Weltabfragen und keine Freigabe.

**Akzeptanz:** Synthetische NBT-Fixtures prüfen Marker, Materialbedarf, Protokoll- und Verbotsfehler, Rotation sowie Überhänge und angehängte Blöcke offline. Die Live-Integrationsprüfung bleibt Teil der Ausführungsmeilensteine.

## 4. Voxel-Linter und A*-Wegebau

**Umfang:** Templates deterministisch expandieren; Kollisionen, Whitelist/Claims, Fundamente/Grading, Wege zu **allen** Außentüren und Material inkl. temporärer Blöcke prüfen. Strukturierte Reports und gebundene Freigabe mit Ablauf, Hash und Snapshot-/Claim-Revision; Live-Recheck vor jeder Aktion.

**Akzeptanz:** Reproduzierbare Tests für Randüberschreitung, Claims, Hänge, schwebende Ecken, Straßenkollision, gesperrte/unerreichbare Türen, unvollständiges Terrain, fehlendes Material, stale Freigabe und sichere Generierung von Fundament/Weg/Gerüst. Fehler blockiert ersten Block; jede generierte Änderung ist selbst geprüft.

## 5. System-2-Stadtplaner und Chronik

**Umfang:** Kompakte Grid-/Semantikkarte, Chronik und unverbindliche Vorschläge; getakteter Planner wählt registriertes Template, Anker, Rotation und Palette, keine frei erfundenen Blockkoordinaten. Provider-Adapter für Gemini Reasoning sowie OpenAI/Anthropic mit gemeinsamer Budgetkontrolle. Linter-Fehler zur begrenzten Umplanung, Status des Projekts persistent.

**Akzeptanz:** Deterministische Provider-Fakes testen bösartige/ungültige Antworten, unbekannte Templates, Budgetende, Concurrent-Reservierungen, Neustart und Vorschlagsisolierung. Nur geprüfte Pläne können zum Executor, Chronik wird nach tatsächlich bestätigtem Ergebnis geschrieben. Integrationstest mit begrenztem Budget und Testwelt.

## 6. Vision-Critic und Website-Feed

**Umfang:** 2–3 sichere physisch erreichte Kamerapunkte, headless `prismarine-viewer`/Canvas/Playwright-PNGs; Vision-Provider, Score/Fehler und deterministisch begrenzter Repair-Vorschlag. Jede Reparatur erneut vollständig durch Meilenstein 4, höchstens zwei Iterationen. Öffentliche Statusprojektion in Redis bzw. atomarer JSON-Export.

**Akzeptanz:** Fixtures für Rendering, defekte/verdeckte Ansichten, unzulässigen Repair, 2-Iterationen-Limit, Timeouts und Budgetende; echter Test auf 1.21.4-Übersetzung und sicheren Kamerastandorten. Feed-Schema, TTL/Staleness, fehlende private Daten, Escaping und Redis-ACL gesondert testen. Bei unsicherem Bild oder nicht reparierbarem Defekt pausieren und melden.
