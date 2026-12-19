# Unleashed World-Builder v2

Der Architekt betreibt eine fortlaufende Welt auf Survival. Sein dauerhafter Arbeitsstand
liegt in SQLite, seine Beobachtungen kommen von Paper und vom eingeloggten Client. Ein
Modell entwirft zum Beispiel eine Hafenstadt oder eine neue Bauform. Ob, wo und mit
welchen Blöcken sie gebaut wird, bestimmen Gelände, Stadtplan und ausführbarer Generator.
Bei gesperrter Free-Quote kann der Bot ein begonnenes Stadtviertel weiterbauen. Ein
HTTP-Fehler ist **kein** Grund, den bezahlten Schlüssel zu benutzen.

## Bestandsaufnahme und Prozessgrenzen

Ausgangspunkt sind die beiden `main`-Stände `30056c2` (AI) und `67c0cbe` (Server).
Die Trennlinie verläuft **nicht** zwischen TypeScript und Java:

| Ort | Verantwortung |
| --- | --- |
| `FestasAIArchitect/packages/shared` | Zod-Verträge, Redis-Client, Blockzustände, Aufträge, Provider-Typen |
| `packages/bot-client` | Node.js 22, Mineflayer, Chat, Budget-Gateway, `SettlementLoop`, Studio, SQLite, physische Ausführung |
| `packages/city-planner`, `packages/verifier` | Stadtplan, Expertenrezepte, DesignScript, Zustandsregistry, Kollision, Wegsuche, PNG-Renderer; außerdem isolierte Blueprint- und Testjob-APIs |
| `packages/voxel-forge`, `packages/world-brain` | Parametrische Geometrie, Skill-Interpreter, Prüfung, räumliche Analyse, Archive, Ziele, Lern- und Quotenstand |
| `plugins/paper-ai-bridge` im AI-Repo | Java 25, Gradle, `FestasAIBridge` 0.5.0 für Paper 26.2. Lebende Welt, Claims, Besitz, Hauptthread-Mutationen, Journal, BlueMap-Atlas und Spur des Architekten |
| `FestasMinecraftServer` | Velocity, ViaVersion/ViaBackwards, Survival und natürliche Weltpersistenz, `survival/plugins/FestasAIBridge/config.yml`, Redis-ACLs, JAR-Staging, Neustart und Diagnose. Keine zweite Java-Quelle |

```text
Microsoft → Mineflayer 1.21.4 → Velocity → Lobby → Survival / Paper 26.2
                 │                       ↑           │
                 │ beobachtete Chunks    │           │ ChunkSnapshot, Claims, BlockData
                 ↓                       │           ↓
SQLite ↔ SettlementLoop ↔ CityArchitect ↔ privates Redis RESP2 ↔ BridgeWorker
             │          ↳ Phasen und Readback                     ↳ BuildService / LivingDetail
             ├─ WorldDirector ↔ WorldArchive, Stadtplan, Forge, Studio, Renderer
             └─ BudgetGateway → GeminiQuotaRouter → genau ein GeminiProvider je Schlüssel
```

Die Minecraft-Verbindung liefert Präsenz, Bewegungen, die Ansicht eines Spielers und
optionale Survival-Handlungen. Sie ersetzt nicht die Bridge. Kein RCON, öffentlicher
HTTP-/WebSocket-Server, WorldEdit oder Schematic-Upload schreibt die Live-Welt.
Sponge-`.schem` und Manifest gehören zum lokalen Blueprint-Katalog; ein importiertes
`.schem` aus `schematics/` wird zu einem normalen Forge-Plan und läuft durch dieselbe Bridge. Die externe
Modellverbindung ist HTTPS REST `v1beta/models/<model>:generateContent` mit
`x-goog-api-key`, kein LLM-SDK. GitHub Actions/SSH transportieren Releases, keine Bauzüge.

**Was vorher bremste:** Es gab bereits Stadtpläne, Expertenhäuser, Dom, Burg, Garten,
einen DesignScript-Compiler, eine Bildjury, eine Bibliothek und mehrphasige Wahrzeichen.
Das Problem war nicht ein fehlender Quadergenerator. Die überwiegend lokalen
Höhen-/Materialproben ergaben kein wiederverwendbares Geländeprofil. Der Client bündelte
zu wenig zusammenhängende Arbeit; die Kosten eines Paper-Ticks blieben bei fixer
Teilgröße unbekannt. Luftvolumen nach einem Abriss waren nicht zuverlässig lesbar.
Regionale Verbindungen, exakte Ist-Masken und wiederverwendbare neue Generatoren fehlten
im laufenden Planer. Eine spätere Materialsuche war kein Beleg für das ursprüngliche
Gebäude. Modellpausen waren auf Rollen verteilt; Entwurf, Kritik und Fehlerpfade konnten
den bezahlten Pool erreichen. Sogar die Deployment-Kopie konnte bei fehlendem Free-Key
den bezahlten Key übernehmen. Diese Pfade sind getrennt bzw. ersetzt.

## 1. Raum: messbare Kacheln statt geschätzter Bauhöhe

`project-site.ts:inspectSite` liest `terrain`, dann `volume`. Beide müssen zum angefragten
Welt-/XYZ-Intervall gehören, höchstens fünf Sekunden alt sein und dieselbe
`claimRevision` haben. Die Aufnahmen sind nicht atomar. Für Zelle `(i,j)` liegt die
Nordwestecke bei `(20i−10,20j−10)`. Eine Aufnahme enthält bis zu 20×20×150 Positionen,
mit Saum bis zu 22×22×135. Die vertikale Suche startet maximal 60 Blöcke unter der
lokalen Referenzhöhe. Paper erfasst nur geladene Chunks. Ein reines Luftvolumen ist eine
gültige Rücklesung; ein Terrainprofil braucht einen gemessenen Boden.

`world-state.ts:analyzeSpatialContext` decodiert die Palette mit
`index = ((x−minX) × depth + z−minZ) × height + y−minY`. Y läuft am schnellsten.
`volume` enthält Materialnamen, nicht sämtliche BlockData-Properties. Für die
Orientierungskontrolle liefert Mineflayer die tatsächlich beobachteten Properties.

| Ausgabe | Berechnung und Verwendung |
| --- | --- |
| `columns[]` | Absolute `x,z,bedY,waterY,depth,skyFrom`, Gradient X/Z (zentral, am Rand einseitig), `coast,cliff,ravine,built,road`. Tiefe zählt die zusammenhängende Wassersäule ab der Oberfläche, `skyFrom` nur nach oben offenes Volumen im Fenster. |
| `strata[]`, `caverns[]` | Materialhäufigkeiten unter der Oberfläche in 8er-Y-Schichten; 6-Nachbar-Floodfill unterirdischer Luft mit `size,minY,maxY,touchesEdge`. Randkomponenten sind keine vollständig vermessenen Höhlen. |
| `roadAxes`, `footprints`, `settlementEdge`, `longestSightline` | Gerade Straßenläufe ab drei Feldern, vierfach zusammenhängende Bauflächen ohne Straßen mit Fläche, Umfang, Bounds und Randmarkierung, äußere Spalten sowie längster freier achsparalleler Blick auf Augenhöhe. |
| `biomeCounts`, `paletteCounts`, `meanSlope`, `min/maxSurfaceY` | Standortvergleich, Materialwahl und kompakter regionaler Kontext. Steilkante ab vier Blöcken Nachbarversatz, Einschnitt bei beidseits mindestens drei Blöcken Anstieg innerhalb von sechs Spalten. |

Das sind lokale Indizien, keine Eigentums- oder Nutzungsnachweise. Dächer und Baumkronen
können die erste feste Oberfläche bilden. `surveyCell` trennt verwendbaren Grund von
Bewuchs; auf Wasser zählt der gemessene Gewässerboden, nicht ein angenommenes Meereshöhen-Y.
`WorldArchive.vicinity` liefert die kompakten Nachbarwerte für Auftragswahl und
Stadtplanung. `joinTiles` verbindet neun **unabhängig** geprüfte Kacheln zu einem
60×60-Mosaik mit absoluten Materialabfragen. Fehlende Kacheln oder unvollständige
Spaltensätze brechen die Anpassung ab. Eine Kachel ist kein Dauerbeleg für spätere Writes.

## 2. Regionen, Straßen und belebte Orte

`layoutTown` verbindet Markt, Hauptstraßen, Gassen, bestehende Häuser und Parks.
`townPlots` richtet Grundstücke zur erreichbaren Straße aus. Ein fehlendes Anschlussstück
kommt vor dem Haus. Gelände und Nutzungsart bestimmen Rampen, Beläge, Tore, Lampen,
Bänke, Bäume, Stände, Felder, Fassaden und Einrichtung. `story.ts` ordnet Werke Kapiteln
zu; Teilbauten schließen ihr Kapitel nicht ab. Der Plan wächst ringweise. Ab Radius 12
kann eine Schwesterstadt entstehen.

`WorldDirector.region` bindet eine Region stabil an Settlement-Scope, Plansaat und
Platz. Wiederbesuche reaktivieren sie. `foundCulture` lässt den Free-Key Fraktionen,
Konflikt, Baustil und Export erfinden. `tradeCorridor` sucht vom neuen Markt zu einer
gebauten Straße der Vorgängerstadt, ohne belegte Grundstücke oder Parks zu durchschneiden.
`tradeRoad={from,to,link:TownStreet[]}` bleibt bis zur Abarbeitung in SQLite.
**Erst** wenn alle Abschnitte einschließlich des Markts als gebaute Straße, Brücke oder
Platz vorliegen, schreibt `trade()` beide Kanten in einer Transaktion. Ein abgebrochener
Korridor erzeugt eine Notiz, keinen erfundenen Handel.

Die regionale Geschichte, Fraktionsmotive und der Vertrag fließen in Folgeaufträge und
Chronikseiten ein. `livingDetails` sucht nach der Bauabnahme freie Stellen über
bestätigten Stützen. `LivingDetail.java` setzt Biome, Bewohner, Bücher oder eingefasste
Kanäle; `inscribe` bleibt der getrennte Weg für beschriftete Schilder. Der Bot erfindet
keine NBT-Daten. Die tatsächlichen Typen und die Wiederholung stehen im IPC-Vertrag unten.

## 3. Bauen in verschiedenen Medien

`forge-site.ts` trennt Idee, lokales Rezept, vermessene Einpassung und Weltkoordinaten.
Vorschau und Ausführung teilen `sourceFor`; ein gutes Vorschaubild ersetzt keine
Standortprüfung. Von sechs wartenden Aufträgen an vergleicht das Studio bis zu drei
Varianten, statt dieselben Ideen erneut einzureihen.

| Domäne | Ausführung |
| --- | --- |
| Land | Messgitter in Z/X-Reihenfolge, verrauschter Massivaufbau, Auf- und Abtrag, weich auslaufende Fundamente, Terrassen und unregelmäßige Baumgruppen. Ufer verwenden die gemessene Wasserlinie und den Abstand trockener Spalten zum Wasser; nasse Spalten bleiben bestehen. |
| Übergang | Bei gerader Nord/Süd- oder Ost/West-Verbindung prüft `forgeCrossing` beide Widerlager und ein 20×5-Profil. Deck über Wasser, Pfeiler bis zum gemessenen Bett, bei mehr als 15 Blöcken Tiefe Hängekonstruktion, sonst Bogen. A* muss beide Enden verbinden. |
| Untergrund | Ausschachtung vor Gewölbe, Rippen, Zugangsrampe, Stützen, Lichtern und optionalen Schienen. Prüfung von Portal zu Portal. Die Hallen können einen eingefassten Lavakanal erhalten. |
| Wasser | `waterlineY` ist explizit: verjüngter Kiel und Ballast verdrängen Wasser, Deck auf Y+1, darüber Kabine, Masten und gewölbte Segel. Jedes eingetauchte Ziel muss im Wasser liegen. Eine gemessene Verankerung verbindet bei Bedarf Kiel und Bett. Untiefen verwerfen den Standort. |
| Luft | Freiraum für den gesamten Rumpf sowie einen temporären Erdpfosten vom festen Boden bis zum tiefsten Punkt vermessen. `unrig` entfernt nur erwartete Gerüstblöcke. Luftfahrzeuge sind gebaute Skulpturen, keine bewegten Entitäten. |

`planExpedition` reserviert alle neun Zellen eines großen Auftrags und prüft Straßen,
Wohnflächen, Ressourcenflächen und geladene Fenster. Große Berge, Wälder, Minen, Tunnel,
Kavernen, Segler, Raum- und Luftschiffe sowie Flugzeuge verwenden diese Variante. Ein
Rezept speichert Profile, Rotation, Verankerung, Kanalkern oder Gerüst, nicht einen
neuen Modellprompt je Phase. Zeitweilig unpassende Vorschläge werden zurückgestellt.

## 4. Voxel Forge und die erweiterbare Werkzeugbibliothek

`VoxelBuilder` führt pro ganzzahliger Position genau einen Zielzustand. `set` validiert
die Palette, `carve` schreibt explizite Luft. Die Ausgabe ist nach Y/X/Z sortiert.
`geometry.ts` stellt Kugel-/Box-SDF, CSG (`min`, `max`, `max(a,−b)`), flächenverbundene
Linien, quadratische Bézierzüge, Kettenlinien, Rotationsprofile, Querschnitts-Lofts und
verzerrtes Rauschen bereit. `city-planner` liefert `validateState`, Kollisionsformen,
Rotation, Treppen-/Slab-/Dachformen, Türen, Achsen, Zäune und Verbindungszustände.
`finish(true)` verwendet dessen Bauteil-Finalisierung. Eine lokale Ausgabe ist auf
262.144 verschiedene Positionen begrenzt; Stadt und Geschichte bestehen aus vielen
solchen Aufträgen.

`ProceduralSkillRegistry.initialize()` registriert bei Start **23** sofort ausführbare
Seeds. `seeds.ts` und `vehicles.ts` sind neben den Expertenrezepten die Referenz:

| Generatoren | Wichtige Parameter |
| --- | --- |
| `house`, `shop`, `church` | `house`, `church`, `floors`, `width`, `length`, `height`, Saat; möblierte Geschosse bzw. Rippen, Apsis, Strebewerk, Querhaus und Türme |
| `road`, `plaza`, `park`, `farm` | `street` mit Verbindungen, Toren, Material, Höhe oder `terrain` für Konturfurchen und Ernte |
| `bridge` | `span`, ungerade `width`, `style=arch/suspension/skyway`, `bed` bzw. Endauflager `supportFloors` |
| `boat`, `ship`, `balloon`, `aircraft`, `airship`, `spaceship` | Abmessungen, `waterlineY`, `masts`, Aufbauten, Hüllen, Gondel, Flügel, Leitwerk, Triebwerke und Akzente |
| `tunnel`, `mine`, `cavern` | Querschnitt, Länge, `entranceDepth`, Zugang und gewölbte Innenräume |
| `grader`, `mountain`, `riverbank`, `tree`, `forest`, `ruin` | `terrain`, `shore`, `waterlineY`, Art, Saat, Palette; `weather` kann echtes Bestandsmauerwerk erodieren |

Beispiel im gebauten Workspace, ohne Netz oder Minecraft:

```js
import { generateSeed, inspectVoxelPlan, SKILL_EXAMPLES, certifySkill, executeSkill } from "@festas/voxel-forge";
const span = generateSeed({ id: "tal", kind: "bridge", width: 5, span: 21,
  style: "suspension", bed: Array.from({ length: 21 }, (_, n) => -5 - n) });
const report = inspectVoxelPlan(span, { ground: (_, z) => -15-z, routes: [[[0,1,-10], [0,1,10]]] });
const cloister = executeSkill(certifySkill(SKILL_EXAMPLES[0]), 2);
```

Neue Bauformen brauchen keinen neuen Seed-Namen im Programm. Der Free-Key bekommt die
Seed-Beschreibungen und zwei **ausführbare** Few-Shot-Programme (`cloister`, `wind-shrine`)
aus `skills.ts`. Der Interpreter versteht ausschließlich lokale Daten:

```text
SkillProgram v1 = {version:1, id:slug, description, parts:[Part] (2..32)}
Part = {shape:box|shell|arch|ellipsoid|spire|dome|beam, material, at:[x,y,z],
        size:[w,h,d], step?:[dx,dy,dz], repeat?:1..12, mirror?:x|z, grow?:x|y|z}
```

Kein `eval`, Import, Dateisystem, Netz, globale Koordinate oder callback. Der Interpreter
berechnet die Expansion vor dem Zeichnen (240.000 Arbeitseinheiten, Skala 1–8).
`certifySkill` fordert unterschiedliche, verbundene und geerdete Ergebnisse auf Skala 1
und 2, jeweils mindestens 60 Blöcke, nicht unter dem Boden und passend für 19×19×30.
Nur ein zertifiziertes Programm mit erwarteter ID gelangt per SHA-256 in den Speicher.
Vor Replay werden Hash und Schema erneut geprüft. Die Registry umfasst bis zu 64 Einträge.

## 5. Kontrolle, Abriss, Ruine und Ersatz

1. `inspectLandmark` prüft die ganze Arbeit erneut, nicht nur den letzten Batch.
   Fehlende Ziele erhalten höchstens eine Reparaturphase mit bis zu 4.096 Positionen.
   `observed` nimmt nur bestätigte nichtleere Blöcke samt verfügbarem Clientzustand in
   die Ist-Maske auf. Ein unbekannter Rest ist kein fertiger Bau.
2. `inspectVoxelPlan` validiert Zustände, Soll-/Ist-Orientierung, Türpaare, Zaunanschlüsse,
   Ackerboden, Pflanzsubstrate, Pflanzenhälften, getrennte Komponenten, Erdung und
   extreme Schlankheit. Fehlende Umgebung in der Maske ist kein Luftblock:
   `nearbyBatch` prüft den Boden live oder anhand eines früheren Ziels im Paket.
   Der Gartengenerator versetzt Farne und Orchideen von steinigem Ufer auf den nächsten
   freien, geeigneten Boden gleicher Höhe und setzt Zuckerrohr am Wasser auf Sand statt
   Kies. Arten und Pflanzendichte bleiben erhalten. Nur die größte Komponente eines
   Flugkörpers darf frei schweben. Lichtausbreitung von Leuchtblöcken
   approximiert dunkle Standplätze. A* arbeitet mit Füßen auf XYZ, Kollisionskörpern,
   Kopffreiheit, Stufen und Leitern. Es prüft ausgewählte Wege, nicht jeden möglichen
   Spielerverlauf. `assessBuild` kombiniert Bautreue, Beleuchtung und Palette mit Abzügen
   für fehlerhafte Zustände, Fragmente und unpassierbare Routen. Teilbau: höchstens 4/10.
3. `renderIso` zeichnet gegenüberliegende Ansichten (SW/NE) aus bestätigten Blöcken.
   Die Free-Bildkritik beurteilt Komposition, Silhouette, Licht und Einpassung. Die
   Warteschlange hält bis zu 32 Prüfungen. Ungültige Urteile wandern nach hinten,
   nach drei ungültigen Antworten werden sie protokolliert und verworfen. Bei einem
   technischen Fehler wartet nur die betroffene Prüfung zunächst zwei Minuten, dann
   doppelt so lange bis maximal eine Stunde. Erst nach `MAX_TOKENS` darf dieselbe
   Free-Prüfung 1.536 statt 768 Ausgabetokens anfordern. Lokale Verschiebungen und
   429 verändern weder Reihenfolge noch Fehlversuche. Studioentwürfe
   haben eine eigene Vorher-/Nachher-Prüfung und Motivbibliothek. Keine Kamera nimmt
   fremden Chat auf. Das Rendering ist keine Messung der Live-Lichtengine.
4. `dueNearby` sucht im Umkreis von acht Zellen nach Bauten mit veralteter Prüfversion
   oder mindestens 24 Stunden alter CPU-Prüfung. Nur eine neue CPU-Prüfung verschiebt
   diesen Zeitpunkt. Effektive Note: `min(integrity, visual ?? 10)`. Ohne vorrangige
   Prüfung oder Erneuerung untersucht `auditLegacy` im selben Planungstakt zusätzlich
   eine geladene Altparzelle. Die gespeicherte Haus- oder DesignScript-Rezeptur muss
   zu Zelle, Drehung und vollständiger oder früherer achtstelliger Kennung passen.
   Erst wenn alle Positionen lesbar sind, archiviert der Bot die tatsächlich
   vorgefundenen passenden Blöcke mit ihrem Zustand. Die ursprüngliche Startzeit
   bleibt erhalten (`version=legacy-recipe`); CPU-Note und Prüfzeit sind neu.
   Die Bildkritik folgt separat. Das zählt nicht als neuer Generatorerfolg.
   Ab `unleashed-2.1` haben geladene Teilbauten bei der Nachprüfung Vorrang.
   Für Gärten rekonstruiert `replayGarden` aus der Historie genau eine zur Ist-Maske
   passende Rezeptur und Drehung. Alle neun Parzellen müssen noch dieselbe Garten-ID
   tragen. Nur fehlende Einzelpflanzen auf freiem, geeignetem Boden kommen in einen
   Nachpflanzauftrag. Erst die vollständige Live-Abnahme aktualisiert den Garten
   unter derselben ID auf `active`, ohne Bauzeit oder Region zu überschreiben.
5. `weak` liefert alte schwache Ein-Parzellen-Häuser und Studioentwürfe sowie fällige
   Abrisswiederholungen. `renewalDistrict` reiht zusammenhängende Grundstücke derselben
   Region inklusive Nachbarn über eine Straße hinweg. Vor jedem Rückbau prüft der
   Director erneut Note, aktuelle Belegung, Identität, Straßenzugang und Ladezustand.
   Kein Löschen einer ganzen Bounding Box: Auch beim Altbestand gilt ausschließlich
   die archivierte Ist-Maske, nie ein bloßes Soll-Rezept oder eine pauschale Note.
6. `demolishState` entfernt oberhalb der Geländehöhe von oben nach unten und füllt
   darunter von unten nach oben mit Erde und Wiese. `weatheredFabric` kann stattdessen
   Mauerwerk und Holz erodieren und vermooste, gerissene oder bewachsene Reste **innerhalb**
   der Maske behalten. Nur eine tragfähige Reststruktur wird als Ruine übernommen.
   Erst bei **0 fehlenden und 0 unbekannten** Positionen werden Lot oder Ruine freigegeben.
   Ein Teilabriss behält die ursprüngliche Maske und den exakten Zielplan samt Palette.
   Nach einem Tag ist ein erneuter Versuch unabhängig von der Kritik möglich. Eine
   blockierte Neubaufläche hält andere Ziele nicht an. Nach vollständigem Neubau wechselt
   der Vorgänger zu `replaced`; eine fertige Ruine erhält eine neue ID und bleibt belegt.

## 6. Entscheidungen, Lernen und Persistenz

`bot-runtime.ts` startet den Siedlungsloop nach dem Survival-Wechsel und lässt nie zwei
physische Schritte gleichzeitig laufen. `SettlementLoop.step()` nimmt zuerst offene
Writes, Readbacks, Phasen und Standortdetails wieder auf. Ist der Arbeiter frei, wählt
`WorldDirector.decide()` aus `renewal`, `critique`, `survey`, `lore`, `infrastructure`
und `seed-build` das ausführbare Ziel mit dem höchsten Nutzen:

```text
U = 0.35 × Dringlichkeit + 0.35 × Wirkung + 0.20 × Neuheit − 0.10 × Aufwand
```

Wiederbebauung hat Vorrang auf einem verfügbaren geräumten Grundstück. Ohne Free-Slot
entfällt das reine Modellziel; Aufklärung, Wegbau, Generatoren, Prüfung und Erneuerung
bleiben verfügbar. Die erste Gründung braucht ein gültiges Charter-Briefing. Ein
Hintergrundauftrag betreibt Studio, Regionalgründung, Bildkritik, Werkzeugentwurf oder
Vorschau; beim Herunterfahren wartet der Bot darauf, bevor er SQLite schließt.

**Rückkopplung:** Erfolgreiche Hausgenome werden bewertet und lokal mutiert. Maße,
häufige Materialien, Beleuchtung, Wegfehler, Post-Mortems und Bildurteile werden zu
Beispielen für die Folgeplanung. Die Schwelle startet bei 5 und steigt höchstens auf 8
(`max(alt, min(8, 65%-Quantil − 2))`). Wegfehler erhöhen die Straßenpriorität.
Nach mindestens 20 visuellen Urteilen und drei Regressionen kann eine seltene Revision
Stiltext, Kritikrubrik, Schwelle und Straßenbias ändern. Das Ergebnis ist eine validierte
Konfiguration, kein Umschreiben von Servercode. Die Chronik speichert kurze Gründe,
Abwägungen, Geschichten, Quoten und Entscheidungen, keine internen Modellgedankengänge.

### SQLite-Schema und Wiederanlauf

Eine Datenbank auf `/data` (WAL, `user_version=3`); die Weltarchive sind additive Tabellen.
`scope = town:<erste 32 Hexzeichen von SHA256(JSON.stringify(ursprüngliche Bounds))>:`
bleibt beim Erweitern auf die WorldBorder stabil. Zeitpunkte sind Unix-ms, außer expliziten
UTC-Tagen und RPC-Deadlines. Die Tabellen liegen in `database.ts` und `world-brain/src/archive.ts`:

```text
world_constructs PK(scope,id):
  regionId,kind,i,j,baseY,version,builtAt,score,disposition, auditedAt,auditedVersion,
  integrity,visual?,mask BLOB = deflateRaw({v:1,palette:[state],blocks:[[[x,y,z],paletteIndex]]})
  disposition = active | partial | ruin | demolished | replaced
world_surveys PK(scope,i,j):
  at,slope,wet,caverns,obstacles,coast,ravines,roads,footprints,sightline, tile BLOB = deflateRaw(SpatialSummary)
world_renewals PK/FK(scope,id → world_constructs):
  retryAt, plan BLOB = deflateRaw({v:1,name,lore,ruin,site:[encodedPhase]})
settlement_work PK(scope): project = PhysicalProject v1 (eine laufende Phase, max. 1 MiB)
architect_cells PK(i,j): state,kind,label,attempts,job_id,updated_at
executor_lease: owner,fencing_token,expires_at_ms
architect_meta PK(key ≤64 Zeichen): value ≤65536 Zeichen
```

Masken speichern absolute Koordinaten, keine materialbasierte Näherung. Leichte
Raw-Deflate-Kompression und Indizes auf Kopfzeilen trennen Planung von großen Blobs.
Beim Lesen gelten Version, Palette und maximal 64 MiB entpackte Daten. Das Archiv ist
kein Snapshot der Umgebung. `architect_cells` gehört zum einen aktiven Weltkonto.

| `architect_meta` | Wert |
| --- | --- |
| `world-lore-graph-v1`, `SHA256("lore:"+id)` | Letzte Regionen als `{version:1,entries}` und einzeln abrufbare `LoreRegion={id,name,culture,era,eras:[{name,since}],aesthetic,settlementIds,relations:[{regionId,kind:history/trade/alliance/rivalry,note}],civilization?,updatedAt}`. `civilization={factions:[{name,motive}],export,style,story,diplomacy,treaty}` |
| `world-skills-v1`, `SHA256(programJSON)` | Index `{version:1,entries:[{id,version,kind,generator,description,digest,seed,successfulRuns,averageScore}]}`; eigene Programme separat unter dem Digest |
| `world-learning-v1`, `architect-chronicle-v1` | Jeweils letzte 64 Einträge: `{id,category,summary,score,recordedAt}` bzw. `{id,at,event,summary,model?,tokenCount?}` |
| `world-brain-last-decision-v1` | `{goal,chosenAt,productiveMode:cpu/llm,score}` |
| `<scope>townPlan`, `region`, `tradeRoad`, `orders`, `rules`, `renewalDistrict` | Stadt, aktive Region, Straßenauftrag, Kommissionen, Lernregeln und Abrisskampagne; alle Schlüssel mit Scope |
| `<scope>visionQueue`, `legacyCursor` | Ausstehende Urteile `[{id,revision?,kind,summary,rejected?,failures?,retryAt?,truncated?}]` und umlaufender Index für geladene Altparzellen. Eine neue Maskenrevision entwertet noch laufende alte Bildprüfungen. |
| `<scope>landmarks` | Letzte zwölf Großwerke `[{id?,rotation?,name,kind?,recipe,reviews}]`; ältere Einträge ohne ID und Drehung benötigen eindeutigen Maskenabgleich. |
| `<scope>landmark`, `landmarkSiteN`, `bridgePending`, `details`, `renew:i,j` | Rezept und Phase, kompaktes Gelände oder Palettenphase, `{project,positions,deadline,before}`, v3-Auftrag, Vorgänger-ID |

`SAVEPOINT settlement_job` gruppiert zusammengehörige Fortschrittsänderungen. Ein
30-Sekunden-Lease kann bei Fortschritt innerhalb von 120 Sekunden erneuert werden,
auch während der neun Survey-Paare. Ein abgelaufener Lease erlaubt keine weitere
Aktion. SQLite und Paper bilden **keine** gemeinsame Transaktion. Vor dem Versand wird
`bridgePending` gespeichert. Bei einer verlorenen oder unklaren Antwort wartet der
Client bis zur Deadline. Nach einer abschließenden Teilantwort kann er schon im
nächsten Schritt zurücklesen. Ist jede Position entweder im Soll oder nachweislich
noch im Ausgangszustand, zählt er nur die erfüllten Ziele und plant den Rest neu.
Fremde Änderungen oder unklare Aufnahmen bleiben bis zu 60 Sekunden in Prüfung.
Die abschließende Gesamtprüfung bleibt obligatorisch.

## 7. Zwei Gemini-Schlüssel, zwei unabhängige Entscheidungen

`startBotClient` erzeugt zwei verschiedene Provider. `generateText` führt ausschließlich
zu `requestFree`; Chat, Entwürfe, Studio, Forschung, Lore, Werkzeugversuche und
Routinebilder nutzen `GEMINI_API_KEY_FREE`. Der Wert darf nicht dem bezahlten entsprechen.
Ein fehlender Free-Key blockiert den Architekten. `GEMINI_API_KEY` ist nur über
`milestone → canEscalate → BudgetGateway → escalate` erreichbar. Kein Provider-Wechsel
bei 429, Timeout, leerer Antwort, Schemafehler oder erschöpftem Tagesbudget.

```text
architect_meta["gemini-router-v1"] = {version:1,sequence,
  free:{events:[[at,tokens,sequence]],blockedUntil,searchUntil,strikes,at,requestsLeft,tokensLeft,
        models?:{"<modell>":<Tageslimit bis, ms>}},
  paid:{day,requests,tokens,blockedUntil,carried?:{requests,tokens}}}
llm_usage_ledger = {id,utc_day,provider,model,price_table_version,
  reserved_microusd,actual_microusd?,reserved_tokens,actual_tokens?,state:reserved|settled|unknown}
```

Free kombiniert auffüllbare Request-/Token-Buckets mit gleitenden 60-Sekunden-Fenstern
für RPM/TPM und 24 Stunden für RPD. Vor dem Netzaufruf wird reserviert, bei belegtem
Erfolg auf echte Usage korrigiert. Die nächste Freigabe wartet, bis genügend **alle**
betreffenden Grenzen frei sind. Die Warteschlange sortiert `critical/high/normal/low`,
höchstens 256 wartend und drei gleichzeitig im Bot. Niedrige Priorität kann innerhalb
der Deadline warten; andere gesperrte Arbeiten werden lokal zurückgestellt. Rohe
Prompts sind nicht dauerhaft gespeichert, Aufträge und Prüfungen schon.

Hintergrundabstand: `max(ceil(60000/RPM), ceil((nächster RPD-Verfall−jetzt)/max(1,RPD−belegt)))`.
Bei leerem Fenster und 1.000 RPD sind das 86,4 Sekunden. Dringliche Anfragen können
kurzzeitig bis zum Minutenlimit vorziehen. `Retry-After` versteht Sekunden und HTTP-Datum.
Kurze 429 und HTTP 5xx beginnen bei mindestens einer Minute und verdoppeln die Wartezeit
bis auf 32 Minuten, bei längerem `Retry-After` bis zu 24 Stunden. Ein Tagesfehler (`PerDay`)
pausiert bis zur nächsten Auffüllung der Tagesquote, Mitternacht pazifischer Zeit plus eine
Minute (`nextQuotaReset`, auch an Tagen mit Zeitumstellung); früher waren es pauschal 24 Stunden
ab dem fehlgeschlagenen Aufruf, was bis zu einem ganzen frischen Tag Freikontingent verschenkte.
Ein beim Start noch gespeicherter 24-Stunden-Block wird einmalig auf diese Auffüllung gekürzt
(`releaseLegacyDailyBlocks`). Ein Serverfehler bleibt `http-server`, kein Quotenurteil oder Wechsel der
Schlüssel. Grounding hat bei Quotenfehlern eine eigene Sperre von mindestens sechs Stunden.

**Freie Modelle reihen sich auf (`freeLadder`).** Die Tageslimits des Freikontingents gelten je Modell
(`…PerDayPerProjectPerModel`), nicht je Schlüssel. Fast alle Routineaufrufe liefen über ein einziges Modell
(`gemini-3.5-flash-lite`); als dessen Tageslimit erschöpft war, stand der ganze Schlüssel rund 13 Stunden still, obwohl die
anderen freien Modelle noch ihr volles Kontingent hatten. Seitdem hat der Router eine Leiter aus freien Modellen
(`freeLadder`: Planer-Modell, `gemini-3.1-flash-lite`, `gemini-2.5-flash-lite`; jedes muss in `freeModels` stehen, höchstens acht).
Ein Tagesfehler auf einem Leitermodell sperrt nur dieses Modell bis zur Auffüllung (`free.models`). Der Auftrag wird ohne
Strike und ohne Schlüsselsperre mit dem nächsten offenen Modell wiederholt; erst wenn alle Modelle der Leiter verbraucht sind,
gilt die schlüsselweite Sperre bis zur Auffüllung wie zuvor. Kurze Fehler (RPM/TPM), HTTP 5xx, Grounding und Modelle außerhalb der
Leiter verhalten sich unverändert. Der bezahlte Schlüssel ist an keiner Stelle beteiligt. Beim Start verschiebt
`splitDailyBlocks` einmalig eine noch gespeicherte schlüsselweite Tagessperre (länger als zwei Stunden) auf das Planer-Modell
(`moveDailyBlock`), sodass ein Neustart die anderen Modelle sofort freigibt. Das Ledger bucht den Aufruf weiter unter dem
angeforderten Modell; das tatsächlich angefragte Modell steht nur im Provideraufruf, `status` zeigt die gesperrten Modelle als
`llm_free_model_<name>_blocked_min`.

`escalationPolicy` verlangt JSON, kein Grounding und genau das konfigurierte Flaggschiff.
Die Entscheidungsbelege kommen aus dem Programm:

| Anlass | Mindestbeleg aus der Ausführung |
| --- | --- |
| Neue Zivilisation | Gründung mit mindestens drei Vierteln; der Aufrufer verlangt zusätzlich einen validierten Free-Entwurf für eine Rivalin einer etablierten Handelsstadt. |
| Neues Werkzeug | Nicht vorhanden, zwei tatsächlich beantwortete und ungültige Free-Versuche. Ein Netzfehler zählt nicht als Versuch. |
| Visuelle Prüfung | Großentwurf, mindestens 95 % bestätigt, PNG und eine Abweichung von mindestens drei Punkten zwischen Vorschau und abgeschlossener Free-Nachprüfung. Keine Aufrundung auf die Schwelle. |
| Lernrevision | Mindestens 20 Prüfungen und drei Regressionen, erneuter Versuch frühestens nach sieben Tagen. |

`deploy/chat-pilot.env` setzt `gemini-3.5-flash-lite`, 10 RPM, 250.000 TPM, 1.000 RPD;
Flaggschiff `gemini-3.1-pro-preview`, maximal zwei Anforderungen und 48.000 **reservierte**
Tokens pro UTC-Tag. Ohne explizite Konfiguration sind beide bezahlten Grenzen null.
Auch Modellabstand, Tagesbudget von 2 USD und gemeinsames Tokenlimit von 2.000.000 gelten.
`BEGIN IMMEDIATE` verhindert konkurrierende Überbuchung. Bezahlte Reservierungen
bleiben im Router verbraucht, selbst wenn das Gateway weniger tatsächliche Tokens verbucht.
Beim ersten Upgrade werden potenziell bezahlte Altreservierungen desselben UTC-Tages
einmal übernommen. Das kann den bezahlten Pfad bis Mitternacht vollständig sperren.
Unklare Providerantworten behalten ihre Reservierung. Details:
[Kostenkontrolle](docs/SECURITY_AND_COST_CONTROL.md).

## Ökosystem-Erweiterung: Atlas und Schematics

Der Architekt veröffentlicht sein Weltgedächtnis als Marker-Sets auf der öffentlichen BlueMap
(`atlas.publish` über dieselbe Redis-Bridge, kein neuer Port, keine Blockänderung). Importierte Sponge-
Schematics (Sponge `.schem` und Litematica `.litematic`: `packages/voxel-forge/src/{sponge,litematic,nbt}.ts`,
`SchematicLibrary`) sind eine weitere Art von Bauaufträgen (`kind: schematic`); die Bibliothek wird leer
ausgeliefert. Die Bildkritik arbeitet mit einer festen Rubrik und einer Fehlerliste, deren Note der Code berechnet
(`packages/bot-client/src/critique.ts`), gegengeprüft durch einen OkLab-Palettenbericht
(`packages/verifier/src/palette.ts`). Handelsstraßen zwischen Siedlungen folgen Geländekosten aus der Vermessung
(`tradeCorridor`, Dijkstra). Begründung, Gegenprüfung und Roadmap:
[`docs/ECOSYSTEM_EVALUATION.md`](docs/ECOSYSTEM_EVALUATION.md).

## Gigabuilds: Meisterplan statt Kachelwerk

Die Stadtgenerierung in Zellen (`layoutTown`, 20 × 20, achsparallele Straßen, Drehungen nur in 90°-Schritten) kann weder
abwechslungsreiche noch sehr große Anlagen erzeugen. Deshalb gibt es daneben einen zweiten Weg, der erst plant und dann
baut: `packages/masterplan` (Vektorplan, Geländemodell, Geländeanpassung, deterministischer Kachel-Kompilierer, 8 Layouts,
47 Gebäuderollen × 15 Baukästen, Gewebe aus Straßen, Mauern, Feldern, Brücken und Hainen, 19 Wahrzeichenarten) und
`packages/bot-client/src/giga/` (Platzsuche, Vermessung, Atelier mit 3 bis 8 Revisionsrunden, Bauen in Kacheln,
Fernwege, Lernen). Der Lauf nutzt dieselbe geschützte Bridge, denselben Landmark-Pfad und dieselben zwei Schlüssel
wie alles andere (Routine frei, ein bezahlter Aufruf höchstens für das Gründungskonzept). Der Weltdirektor kennt dafür ein
Ziel `gigabuild`. Aufbau, Zustandsmaschine, Grenzen: [`docs/GIGABUILD.md`](docs/GIGABUILD.md); Tabelle und Schlüssel:
[`docs/DATA_CONTRACTS.md`](docs/DATA_CONTRACTS.md).

**Makro-Standortwahl und Bulk-Bau.** Die Platzwahl liest die ganze Karte über die Bridge-Familie `world.*` (Regionsliste,
32-Blöcke-Zellen je Region, exakte Säulen, Chunky-Vorerzeugung), ohne dass der Bot hinläuft, und grenzt in vier Runden ein
(Weltkarte ordnen, Gelände ansehen, Probeentwurf, Feinvermessung). Das Biom entscheidet hart über den Baukasten
(`masterplan/biome.ts`), und Sperrzonen (Heimatsiedlung, andere Werke) schließen Plätze aus (`giga/zones.ts`). Gebaut wird
Kachel für Kachel mit **einer** Anfrage `build.stamp` (bis 120.000 Blöcke, einmal vorab geprüft, in Scheiben nach Server-MSPT
gesetzt), statt Stand für Stand zu laufen. Planen darf lange dauern (mindestens drei Revisionsrunden), Bauen soll zügig
gehen. Die Anfrage trägt die Blocknamen des Servers (`chain` → `iron_chain`): ein einziger der Bridge unbekannter
Paletteneintrag ließe sie die ganze Kachel abweisen, und ein Test prüft jede Palette echter Pläne gegen ihre statischen
Regeln. Abgewiesene Kacheln setzt ein fertiges Projekt in einer zweiten Runde nach (`GigaBuilder.reopen`). Die Verträge
stehen in [`docs/DATA_CONTRACTS.md`](docs/DATA_CONTRACTS.md) (`build.stamp` v4, `world.*` v1).

## IPC, Ausführung und Abnahme

`RedisBridgeClient` schreibt JSON im Feld `payload` nach `festas:ai:rpc:requests`.
`BridgeWorker` liest als Gruppe `bridge`, dedupliziert mit `rpc:lock:<requestId>` und
speichert unter `festas:ai:rpc:reply:<requestId>` (max. 4.096 Bytes) die Antwort.
Snapshots liegen separat unter `festas:ai:snapshot:<snapshotId>` (max. 1 MiB).
Read-Antworten und Snapshots leben 60 s, Build-Antworten 600 s. At-least-once, kein
verteiltes Exactly-once. Statusprojektion: `festas:ai:public_status`, 180 s.

| Vertrag | Pflichtfelder und Semantik |
| --- | --- |
| v1 | `schemaVersion,requestId,deadline,operation,bounds:{world,min,max}`. `terrain`, `volume`, `claims`, Punkt- und Frontierprüfungen; `assist`, `inscribe`, `relocate`, `say`, `whisper` sind eigene Operationen, keine Modellwerkzeuge. |
| v2 `build.apply` | `requestId,jobId,deadline,world,origin,rotation,planHash,blocks:[{position,state,expectedMaterial?}]`. Relative Ziele, Rotation um Y. `expectedMaterial` ist eine Material-ID für Abriss, Gerüstabbau und Nachpflanzung. `chain` des Clients wird zu `iron_chain` für Paper, auch in der Bedingung. `build.undo` verwendet das vorhandene Jobjournal. |
| v3 `build.apply` | `requestId,jobId,deadline,world,details:[{kind,position,...}]`. 1–32 absolute Ziele, keine Blockliste. `biome` in 4³-Zellen, `resident` (Kuh, Schaf oder Dorfbewohner), `chronicle` (`WRITTEN_BOOK` auf neuem Pult), `channel` (drei Wasser-/Lavazellen mit Steinziegelboden und -wänden sowie Glasdecke). |
| v2 `BuildResult` für beide Writes | `requestId,jobId,status,appliedBlocks,skippedBlocks,snapshotRevision,error`, bei Fehler `worldState=unchanged/partial/unknown`. Bei v3 zählen die Felder Details in Listenreihenfolge. |

**Ausführung:** Vorbereitung → Aushub/Verankerung → Fundament → Tragwerk →
Dach/Hülle/Gewölbe/Takelage → Ausstattung → Gerüstabbau → Ist-Prüfung → Ortsdetails.
Forge teilt Phasen bei 3.800 Zielen. `nearbyBatch` gruppiert über Schichten, maximal
512 Ziele pro Bauphase, sonst 96, bis 512 X/Z-Spalten und 65.536 Rücklesepositionen.
Wand und Stütze kommen vor abhängigen Blöcken. Bei einer eindeutigen Stützablehnung
wartet nur der betroffene Block drei Minuten. Die Standplatzsuche prüft dieselben
ersetzbaren Materialien wie der Batch, auch unter Wasser. Für tiefe Pfeiler kommen
beide Ufer als Standplätze infrage. Scheitert der Fußweg, kann Paper den Bot zu
einem geprüften Standplatz versetzen (bis 192 Blöcke). Geschrieben wird weiterhin
erst in Reichweite (Client 47, Paper 48). Nach Schreibbestätigung, Rücklesebestätigung,
Teilabgleich oder Einzelrückstellung folgen je 2 s, auf andere aktive Schritte 5 s,
auf Leerlauf regulär bis 90 s. Das sind Wartezeiten, keine gemessene Rate.

**Paper:** Survival konfiguriert 90 gemeinsame RPCs/min, 16 Chunks/Aufnahme, zwei
Chunks/Tick, zwei parallele Snapshot-Jobs, 5 s Lese- und 300 s maximales Build-Fenster.
V2 erlaubt 65.536 Ziele und 262.144 Positionen im Auftragsvolumen. Redis, Auswertung
unveränderlicher ChunkSnapshots, Serialisierung und Journal-I/O laufen getrennt vom
Hauptthread. Die Bukkit-API mutiert nur auf dem Hauptthread; kein unsicheres asynchrones
`setBlockData`. `BuildService` hält Material-/Zustands-Caches und passt Normalisierung,
Vorprüfung und Schreibteil an die gemessenen Nanosekunden je Block an. Zielzeit pro
Teil: 2 ms unter 40 MSPT, 1 ms unter 46, sonst 0,4 ms. Steigende Kosten werden sofort,
sinkende geglättet übernommen. Maximal 128 Blöcke je Teil; unter 18 TPS wird gewartet.
Die bereits bestehende Serverprüfung und das v2-Journal bleiben die Instanz für
Actor, Weltzustand und Mutation. Es gibt keinen zusätzlichen Snapshot-/Freigabedienst.

V3 arbeitet einzeln pro Tick, ohne v2-Undo. Bewohner und Buch verwenden persistente
Chunk-Quittungen; Biom und Kanal werden am Istzustand erkannt. Der Client behält
`jobId`, erneuert `requestId` und setzt beim ersten unbestätigten Detail fort.
Nach drei Versuchen ohne Fortschritt wird der Rest als unvollständig gemeldet.
Ein Absturz zwischen Mutation und persistierter Quittung ist nicht atomar abgedeckt.

**Release:** Zuerst den exakten AI-Stand mit Node 22 und Java 25 verifizieren. Nur
`main` kann den Bot ersetzen. Der Server-Workflow baut aus grünem AI-`main`, prüft
beide Revisionen und die JAR-Prüfsumme und stellt JAR und Konfiguration bereit.
**Staging ist keine Aktivierung.** 90 RPCs und v3 benötigen die neue JAR beim selben
Survival-Neustart. Danach `status` und `diagnose` getrennt ausführen. Aktive JAR,
`bridge_loaded`, `bot_in_survival`, Fehler, aufeinanderfolgende `bridge_perf`-Proben,
bestätigte Blöcke und Quoten vergleichen. Siehe [Betrieb](docs/CHAT_PILOT_RUNBOOK.md)
und [Datenverträge](docs/DATA_CONTRACTS.md).

**Nachweisgrenzen:** Die Tests prüfen u. a. 100.000 archivierte Positionen,
eine durch Neustarts fortgesetzte Farm, neun Kacheln mit Lease-Erneuerung, genaue
Wiederaufnahme nach 511/512 Wetterungszielen, Blockzustände, Wasserlinie, Pfade und
Budgetgrenzen. Sie simulieren keinen dauerhaft belasteten Paper-Server. Ein
angrenzender Altbau ohne Rezept, ein unvollständiger Handelsweg, ein nicht geladener
Chunk oder geänderte Block-Entities können Arbeit verhindern. Große Werke sind derzeit
vermessene Einzelaufträge, keine unbegrenzte Parallelmutation. Geländeheuristiken,
verkettete Parzellenerneuerung und lokale Tunnel sind keine globale physikalische
Simulation. Weder Qualitätszuwachs, 24/7-Verfügbarkeit, Free-Anteil, echte Anbieterquote
noch konstante MSPT folgen aus einem grünen Build.
