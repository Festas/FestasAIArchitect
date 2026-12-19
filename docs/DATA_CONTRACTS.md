# Datenverträge v1 (Read-Bridge/Blueprints/Planner), Bridge Build-RPC v2/v3, Claim-Adapter v2, Executor v1, Verifier v2 und SQLite v3

`packages/shared` validiert die produktiven Redis-Nachrichten: Snapshots und Punktoperationen v1,
Voxeländerungen und Undo v2, Ortsdetails v3. Beide Build-Versionen antworten in v2. Der
[Siedlungsloop](../ARCHITECTURE_UNLEASHED.md) verwendet SQLite v3 mit additiven Welttabellen.
UTF-8/JSON, RPC-Zeitstempel in RFC 3339, Request- und Job-IDs als UUID, Blockzustände als
Namespaced-IDs mit sortierten Properties. Ganzzahlige XYZ-Positionen, Grenzen inklusiv,
Rotation im Uhrzeigersinn um Y. Keine privaten Daten oder Credentials in Redis-Keys.
Unbekannte Felder und Versionen ablehnen. Keine Nachricht allein aufgrund eines Modellurteils akzeptieren.

Der Paper-Servicevertrag zur Claim-Prüfung ist unabhängig davon v2. Jeder Provider nennt ein
Schutzsystem, unterstützt die installierte Version explizit und prüft die konfigurierte Bot-UUID
lesend. Bei fehlender oder unbestimmter Prüfung gilt `unknown` vor `protected`; andernfalls
genügt eine Ablehnung für `protected`. `allowed` verlangt vollständige Zustimmung.
`claimRevision` bindet die sortierten Schutzsysteme, Versionen, Adapterrevisionen und den
Hash der Bot-UUID. Fehlende, mehrdeutige, deaktivierte oder inkompatible Provider und ein
Revisionswechsel verhindern Freigabe. Nur ohne unterstütztes Schutz-Plugin und mit
`claimProtection.required=false` reicht die Bounds-Prüfung.

## Gestaltungskritik v1

Die unabhängige Gestaltungskritik v1 liegt in `design_reviews` je `(scope,id)` mit
`reviewed_at` (Unix-ms) und `verdict` (striktes JSON: `schemaVersion:1`, `score` 1–10,
`improve` depth/contrast/silhouette/rhythm/variety, `setting` lanterns/courtyard/avenue).
Sie enthält keine Befehle, Koordinaten oder Freitextfelder und ersetzt keine Weltprüfung.

### Bild-Urteil mit Rubrik (Design-Studio, Weltdirektor)

Die Bildjury (wie bisher: kostenloser Schlüssel, Meilensteinprüfungen über die bezahlte Eskalation) antwortet mit festen Kategorien und einer Fehlerliste. Die **Note
berechnet der Code**, nicht das Modell (`packages/bot-client/src/critique.ts`):

```json
{"scores":{"silhouette":0-10,"detail":0-10,"function":0-10,"story":0-10,"terrain":0-10},
 "defects":["flat_walls","flush_roof","monotone_palette","floating_parts","no_entrance","terrain_clash","unlit","proportion_off"],
 "strengths":["…"],"improve":["…"],"note":"…"}
```

- Gewichte: `silhouette` 1,5; `detail` 1,5; `function`, `story`, `terrain` je 1. `terrain` nur bei Standortbildern.
  Gewichteter Mittelwert minus Fehlerabzüge (`flat_walls` 1,5; `monotone_palette` 1,5; `floating_parts` 1,5;
  `flush_roof` 1; `no_entrance` 1; `terrain_clash` 1; `unlit` 0,5; `proportion_off` 0,5), auf 1–10 begrenzt, eine
  Nachkommastelle. Mindestens drei gültige Kategorien, sonst gilt das alte Feld `score`; Unbekanntes wird ignoriert.
- **Gemessene Fakten schlagen Behauptungen:** Der OkLab-Palettenbericht (`packages/verifier/src/palette.ts`) kann
  `monotone_palette` hinzufügen (≥ 150 gezählte Blöcke, dominantes Material ≥ 70 % oder höchstens 2 Materialien) oder
  einen behaupteten Fehler dieser Art entfernen. Die Fixtexte der Fehler und Palettenhinweise landen in `improve`.
- **Rückwärtskompatibel:** `{"score":n,…}` wird weiter gelesen. Gespeicherte Studio-Zustände sind additiv
  (`scores`, `defects` optional).
- Der Design-Compiler liefert zusätzlich `report.repairs`: je abgelehntem Motivblock die genaue Korrektur
  („`oak_plank` … meinten Sie `oak_planks`“, höchstens 6, drei davon gehen in die Revision).

## Paper Bridge build.apply/build.undo v2

`BuildApplyRequestSchema` und `BuildUndoRequestSchema` in `packages/shared/src/build-bridge.ts` sind strikt und unabhängig von den unveränderten Read-RPCs v1. `build.apply` enthält `schemaVersion: 2`, `requestId`, `deadline`, `operation`, `jobId`, den 64-stelligen Hex-`planHash`, `world`, absoluten `origin`, `rotation` (`0|90|180|270`) und `blocks` mit lokalen ganzzahligen Positionen sowie Minecraft-`BlockData`-Strings. Die Bridge rotiert Koordinaten und richtungsabhängige Blockdaten deterministisch. Doppelte Zielpositionen, unbekannte Felder und ungültige States werden abgelehnt. `build.undo` enthält nur Request-/Job-ID und Deadline; der Job-Hash und die Vorher-Zustände stammen ausschließlich aus dem plugin-eigenen Journal. Die aktuelle Implementierung akzeptiert inline `blocks`; die alternative Bibliotheksreferenz auf gehashte Sponge `.schem` v2/v3 wird nicht akzeptiert, solange kein isolierter, gehärteter Decoder/Bibliotheksspeicher installiert ist.

Ein identischer Zustand zählt als übersprungen. Die Bridge darf in Luft, über natürlichem
`build.replaceable-materials`-Terrain und mit `build.replace-own-builds=true` über eigenen,
zugelassenen Blöcken bauen. Für eigene Blöcke muss `ownership/<welt>.bin` die Position führen;
dieses Ledger wird beim ersten Start aus nicht rückgängig gemachten Journalen initialisiert.
Änderungen durch Spieler, Feuer, Explosionen, Kolben, Entities oder Flüssigkeiten entziehen
die Eigentumsmarkierung. Bestehende Block-Entities werden nicht ersetzt. Entfernen setzt
`build.allow-clearing=true` voraus. Für Wasser gilt die separate Verdrängungsregel unten.
Auch im WorldBorder-Modus gelten Claims, aktuelle Spielerpositionen und `build.reach`
(Standard 6, maximal 96, Survival 48). Die Punktoperation `relocate` versetzt den Bot
auf einen geprüften Standplatz innerhalb von 192 horizontalen Blöcken.

Erfolg liefert `status: "completed"`, `appliedBlocks`, `skippedBlocks` und `snapshotRevision`.
Bei Fehlern kommen die bis dahin beobachteten Zähler, die Revision (falls verfügbar),
`worldState: "unchanged"|"partial"|"unknown"` und ein fester Fehlercode zurück.
Bei `partial`/`unknown` Istzustand und Journal abgleichen. Pro Auftrag höchstens 65.536
Ziele im konfigurierten Volumen (Standard 262.144). `build.enabled` ist im Beispiel aus.
Survival arbeitet adaptiv mit höchstens 128 Blöcken je Tick. Nach der Vorprüfung werden
je Teil Claims, Bounds, geladene Chunks, Spielerabwesenheit im Zielvolumen, TPS und
Ausgangszustand erneut geprüft. Unter `minimum-tps` pausiert der Lauf. Für Anbauteile
zählt die Stütze unmittelbar vor dem Setzen, auch wenn sie im selben Paket früher kam.
V2 übernimmt keine Schildertexte, Inventardaten, Befehle oder Flüssigkeiten als Ziel.

Für `DENIED / Unsupported placement` prüft Paper in Antragsreihenfolge. **Nur ohne
Skips** ist `appliedBlocks` der nullbasierte Index des abgelehnten Ziels: `skippedBlocks`
enthält schon identische Blöcke des ganzen aktuellen Teilpakets, auch hinter der
Fehlerstelle. Der Bot nutzt diesen Index ausschließlich zum zeitweisen Zurückstellen.
Bei `partial` wird das Paket frisch zurückgelesen. Gemischte Ergebnisse zählen nur
bei vollständigen Ausgangsmaterialien und ausschließlich Soll- oder Vorzuständen je
Position. Die Zähler ersetzen weder diese Prüfung noch die Abnahme des Gesamtwerks.

Vor jeder Weltänderung wird der Vorher-/Nachher-Zustand des gesamten Batches asynchron in `undo-<jobId>.jsonl` geschrieben und fsync-abgesichert. Manifest, Pausezustand und Audit-Log liegen im Plugin-Ordner; das Audit-Log rotiert begrenzt. Ein unvollständiges Journal wird nie automatisch wiederholt; nach Neustart muss Ist-/Soll-/Vorzustand geprüft und explizit `/architect undo <jobId>` (oder `build.undo`) benutzt werden. `/architect pause|resume|status|undo <jobId>` erfordert `festas.architect.admin`; Pause bleibt persistent und Fehler beim Schreiben lassen den Pfad pausiert. Redis nutzt den bestehenden privaten `festas:ai:rpc:requests`-Stream und `festas:ai:rpc:reply:<requestId>` mit höchstens zehn Minuten TTL; zusätzliche Ports/Namespaces gibt es nicht. Antwort- und Requestgrößen, Timeout, Batches, TPS und Jobrate sind hart begrenzt.

`projectBatchRequest` hasht die JSON-Daten `{projectId,world,origin,blocks}` mit SHA-256.
Vor dem Hashen und Senden übersetzt `paperState` das Clientmaterial `minecraft:chain`
zu `minecraft:iron_chain`, auch in `expectedMaterial`. Der Hash ist keine Signatur.
Nur der deterministische Ausführungspfad darf Schreibaufträge veröffentlichen;
Chat und Modell erhalten keine Redis-Tools.

### Erweiterungen ab FestasAIBridge 0.3

`volume` liefert auch reine Luftvolumen. Die Claim-Probe verwendet dann `minY`; eine `terrain`-Abfrage
braucht weiterhin einen Boden. Die Reihenfolge der Indizes ist X, Z, Y (Y läuft am schnellsten).
Für den produktiven Siedlungsloop sind `terrain` und `volume` separate, maximal fünf Sekunden alte Aufnahmen
mit identischen Bounds und Claim-Revisionen, keine atomare gemeinsame Aufnahme.

Beim v2-Block ist `expectedMaterial` optional (`minecraft:<name>` ohne Properties). Rückbau und
Gerüstentfernung senden die beobachtete Material-ID mit. Paper akzeptiert nur diesen Ausgangszustand
oder das bereits erreichte Ziel. Ältere Bridges lehnen das Zusatzfeld ab. `build.displace-water` erlaubt
massive Rümpfe und Pfeiler im Wasser (Steinziegel, polierter Andesit, Fichten- und Schwarzeichenbretter,
Fichtenstamm, Bruch- und Sandstein). Wasser ist kein allgemeines Baumaterial.

`LivingBuildRequestSchema` ist ein **separater** `build.apply`-Auftrag v3 mit `requestId`, `jobId`,
`deadline`, `world` und 1–32 `details` an absoluten `position`-Tripeln statt `blocks` und Rotation:

| `kind` | Zulässige Daten |
| --- | --- |
| `biome` | `biome`: meadow, cherry_grove, flower_forest oder lush_caves; Prüfung der ganzen 4³-Zelle |
| `resident` | `species`: sheep, cow oder villager auf freiem Platz |
| `chronicle` | `title` bis 32 Zeichen und 1–8 Klartextseiten `pages` bis je 240 Zeichen für ein neues Lesepult |
| `channel` | `fluid`: water oder lava in einer vollständig mit Steinziegeln und Glas eingefassten Dreierkammer |

`build.living-details` ist standardmäßig aus. Die Bridge prüft den eigenen Unterbau, die Live-Bedingungen
und die konstante Claim-Revision erneut je Detail. Die Antwort bleibt `BuildResultSchema` v2; die beiden
Zähler bezeichnen hier ausgeführte bzw. bereits vorhandene **Details** in Listenreihenfolge. Kein v2-Undo:
Biom und Kanal sind zustandsbasiert, Buch und Bewohner erhalten persistente Quittungen am Startpunkt im
Chunk. Wiederholung desselben Auftrags darf keinen neuen Bewohner erzeugen, auch wenn der erste weggelaufen ist.
Das ist keine atomare Transaktion mit externem Chunk-Speicher. Kein Payload akzeptiert NBT oder Kommandos.

## BlueMap-Atlas `atlas.publish` v1 (ab FestasAIBridge 0.4.0)

Reine Anzeige: kein Blockschreiben, keine Claims. Quelle `packages/shared/src/atlas-bridge.ts`
(`AtlasPublishRequestSchema`, `AtlasResultSchema`), Spiegel in `AtlasDocument.java`. Transport wie v1 über
`festas:ai:rpc:requests`; die Antwort liegt unter `festas:ai:rpc:reply:<requestId>` (60 s, höchstens 4.096 Bytes).

| Feld | Semantik |
| --- | --- |
| Anfrage | `schemaVersion:1, requestId, deadline, operation:"atlas.publish", world, revision (sha256 hex), sets[]`; höchstens 1 MiB |
| `sets[]` | `id` (Slug), `label`, `defaultHidden`, `sorting`, `markers[]`; höchstens 8 Sets, 600 Marker je Set, 2000 gesamt, keine doppelten IDs |
| `poi` | `id,label,position[x,y,z],icon: civilization\|landmark\|chronicle\|ruin,detail?` |
| `area` | `id,label,points[[x,z]…] (3–48),minY,maxY,color #rrggbb,opacity 0,05–0,9,extrude,detail?`; `extrude:false` ist ein flacher Umriss bei `minY` |
| `line` | `id,label,points[[x,y,z]…] (2–64),color,width 1–8,detail?` |
| `detail` | `title`, bis 12 `rows[[Schlüssel,Wert]]`, optional `body` (≤ 1200 Zeichen). **Klartext**: ohne `<`, `>`, `&`, `"`; Java escaped zusätzlich |
| Antwort `ok` | `status,revision,bluemap: active\|absent,sets,markers,maps,error:null`. `absent` heißt gespeichert, erscheint beim nächsten BlueMap-Start |
| Antwort `error` | `error.code`: `PAUSED` (Atlas per `atlas.enabled` abgeschaltet), `BOUNDS` (fremde Welt), `LIMIT`, `TIMEOUT`, `INTERNAL`; `revision:null` |

Die Bridge speichert das Dokument atomar in `plugins/FestasAIBridge/atlas.json` und setzt in BlueMap die Sets
`festas-atlas-<id>` je Karte der Welt (Fremde Sets bleiben unberührt). Die Antwort bei Fehlern hat ein **eigenes**
Format (kein Snapshot-Fehler), damit der Bot sie parsen kann. Eine ältere Bridge antwortet nicht mit dem
Atlas-Format; der Bot behandelt das als „nicht verfügbar“ und versucht es später erneut.

Popups der Bauten enthalten die Zeile `Baustoffe`: die höchstens sechs meistgenutzten Materialien mit Stack-Rechnung
(„440 Oak Planks (6 St. + 56)“; Schilder und Banner stapeln zu 16, Doppelstufen zählen doppelt, Wasser, Luft und Licht
nicht). Sie wird einmal aus der Maske berechnet und im Footprint-Cache der Zeile abgelegt; ältere Caches ohne
Materialien werden beim nächsten Lesen einmal ergänzt.

### Spur des Architekten (ab FestasAIBridge 0.5.0, kein Teil von `atlas.publish`)

Der Server zeichnet den Weg **nur des konfigurierten Architekten-Kontos** (`claimProtection.bot-uuid`) als Linie in
das BlueMap-Set `festas-trail` (bewusst nicht `festas-atlas-*`, damit ein neuer Atlas es nie als veraltet entfernt).
Schalter `atlas.trail` (Plugin-Standard `false`, benötigt `atlas.enabled`). Alle 5 Sekunden eine Position, Schritte
unter 1,5 Blöcken zählen nicht, ein Sprung über 48 Blöcke oder ein Weltwechsel beginnt eine neue Spur, höchstens 256
Punkte im Speicher und 64 Eckpunkte im Marker. Es gibt keinen Namen, keine UUID und keinen Spieler im Dokument; die
Spur liegt nur im Speicher und verschwindet beim Neustart. Über Redis wird dafür nichts übertragen.

### Schematic-Rezept (Forge `source.schematic`)

`{ "schematic": { "name": string, "data": "<base64 gzip Sponge .schem oder Litematica .litematic>", "rotation": 0|1|2|3 } }`.
Das Format wird am Inhalt erkannt (Wurzel mit `Regions` = Litematica, v5–v7, alle Regionen). Die Datei steckt
im Rezept, damit ein Replay das Verzeichnis `schematics/` nicht braucht. Grenzen: komprimiert ≤ 256 KiB,
Volumen ≤ 4.194.304, Palette ≤ 4096, ≤ 262.144 Blöcke; Parzelle x,z ≤ 20, y ≤ 96. Verworfene Zustände
(nicht in der Survival-Palette) werden je Material gemeldet, `waterlogged` entfällt.

## Paper Bridge `build.stamp` v4 (Bulk-Pfad für Gigabuild-Kacheln)

`BuildStampRequestSchema` in `packages/shared/src/build-bridge.ts` ist der Schreibpfad für große Kacheln. Die Warteschlange von
`build.apply` validiert jeden Block dreimal und führt ein Journal; das begrenzt sie auf einige hundert Blöcke je Sekunde. Ein
Stamp wird einmal vorab geprüft (Palette gegen die Erlaubnisliste, Schutz je Säule und Abschnitt, Spielermarker je Chunk) und
dann in Haupt-Thread-Scheiben gesetzt, deren Zeitbudget der durchschnittlichen Tickzeit folgt (14 ms je Tick bei unter 20 ms, dann
8, 4 und 1,5 ms, ab 46 ms nur 0,5 ms). Quelle Java: `StampService.java` (Bukkit), `StampData.java` (reine Logik, Test `StampDataTest`).

| Feld | Semantik |
| --- | --- |
| Anfrage | `schemaVersion: 4`, `requestId`, `jobId` (UUID, klein), `deadline`, `operation: "build.stamp"`, `world`, `min` (absolute Ecke `[x,y,z]`), `palette` (1–4096 eindeutige Blockzustände **unter den Namen des Servers**: `minecraft:chain` geht als `minecraft:iron_chain` hinaus, wie bei `build.apply`; `stampRequest` wendet `paperState` an), `count` (1–120.000, `STAMP_MAX_BLOCKS`), `data` (Base64 von `count × 8` Bytes) |
| Datensatz | je Block vier Little-Endian-`u16`: `dx, dy, dz` relativ zu `min` (Spanne höchstens 65.535 je Achse) und der Paletten-Index. **Die Reihenfolge der Datensätze ist die Setzreihenfolge**; der Bot liefert sie bereits geordnet (Terraforming, Gewebe, Struktur, Detail). `encodeStamp`/`decodeStamp` sind die einzige Quelle der Kodierung |
| Antwort | `BuildResultSchema` (`schemaVersion: 2`): `status:"completed"` mit `appliedBlocks`, `skippedBlocks` (schon identisch) und `refusedBlocks` (Schutz, Spielerbauten, Marker, Spieler im Weg: einzelne Blöcke brechen den Stamp nie ab); sonst `status:"error"` mit `error.code` (`PAUSED`, `LIMIT` auch wenn ein `build.apply`-Job läuft, `DENIED`, `BOUNDS`, `UNLOADED`, `TIMEOUT`, `CLAIMS_UNKNOWN`, `INTERNAL` …). **Ein einziger Paletteneintrag außerhalb der Zulassungsliste** (oder ein ungültiger, nicht platzierbarer oder interaktiver) **lässt die ganze Anfrage mit `DENIED` scheitern**, bevor ein Block gesetzt wird; die Meldung ist ein fester Satz (`A stamp block is not in the configured safe allowlist`, …) ohne den Namen des Eintrags |
| Eigenschaften | idempotent (derselbe Stamp noch einmal setzt nur, was fehlt), **kein Undo-Journal** (der Eigentümer wollte eine uneingeschränkte Sandbox; das Eigentumsregister lässt den Architekten eigene Blöcke überschreiben), Flüssigkeiten werden nie abgelassen, höchstens 128 Chunks je Stamp. Grenzen wie bei `build.*`: Anfrage ≤ 20 MiB, Antwort ≤ 4096 Bytes, höchstens 90 Anfragen je Minute für alle Familien zusammen |

## `world.*` (Survey und Pre-Generation) v1

Lese- und Betriebsfamilie für die **Standortwahl im Großen** (riesige KI-Siedlungen): welche Teile der Welt erzeugt sind,
ein grober Gelände-, Biom- und Bauwerksüberblick je 512×512-Region und ein Säulen-Survey in voller Auflösung, ohne dass der
Bot in der Nähe ist. Es werden keine Blöcke gesetzt; die einzige Schreibwirkung ist `world.pregen` (startet Chunky). Quelle
`packages/shared/src/world-bridge.ts` (`WorldRequestSchema`, `WorldResultSchema`, `RedisBridgeClient.worldQuery`), Java:
`WorldMath.java` (reine Logik, Test `WorldMathTest`) und `WorldService.java` (Paper-Anbindung). Transport wie `atlas.*`:
`XADD festas:ai:rpc:requests payload=<json>`, Antwort `SET festas:ai:rpc:reply:<requestId> <json> EX 60`. Die Bridge routet
nach dem Präfix `world.`; Request-ID, Sperre, Ratenlimit und Deadline gelten wie bei den anderen Familien.

| Feld | Semantik |
| --- | --- |
| Anfrage | `schemaVersion:1`, `requestId` (UUID, klein), `deadline` (ISO-8601), `operation` (`world.index`, `world.macro`, `world.columns` oder `world.pregen`), `world` plus Zusatzfelder. Die Feldmenge ist strikt (fehlendes oder unbekanntes Feld → `INTERNAL`); `world` muss die konfigurierte Welt sein, sonst `BOUNDS` |
| Antwort `ok` | `schemaVersion:1, requestId, status:"ok", operation, world` plus Nutzlast der Operation |
| Antwort `error` | `status:"error", operation` (`world.unknown`, wenn sie nicht lesbar ist), `error:{code,message}` mit `message` ≤ 200 Zeichen. `code`: `BOUNDS` (fremde Welt, Geometrie, außerhalb der Weltgrenze), `LIMIT` (Größe, Schritt, Radius, TPS unter `minimum-tps`, Abkühlzeit), `TIMEOUT`, `UNLOADED` (Welt oder Chunky fehlt), `PAUSED` (nur `world.pregen`), `INTERNAL` |
| Grenzen | Sperre `festas:ai:rpc:lock:<requestId>` 20.000 ms (keine Build-Anfrage: kein 20-MiB-Limit, keine Build-Sperrdauer). Die Antwort hat höchstens 900.000 Bytes (sonst `LIMIT`, nie abgeschnitten). `worldQuery` wartet höchstens `min(deadline, jetzt + 14 s)`, liest höchstens 1.500.000 Bytes und verlangt dieselbe `requestId` |

**`world.index`** (keine Zusatzfelder). Nutzlast: `regions[[rx,rz,mtimeSekunden,größeKiB]…]` = jede Regionsdatei
`r.<rx>.<rz>.mca` der Überwelt mit mehr als 8 KiB, die dem Spawn nächste zuerst (Abstand vom Spawn zum Regionsrechteck),
höchstens 4096; `source:"files"|"probe"`; `spawn:[x,z]`; `border` (halbe Kantenlänge der Weltgrenze in Blöcken);
`chunky` (Plugin Chunky aktiv). Verzeichnis: `<Welt>/region`, sonst `<Welt>/dimensions/minecraft/overworld/region`. Gibt es
keines davon (oder ist keines lesbar), ist `source:"probe"`: bis zu 169 Regionen (13×13 um die Spawn-Region, an der
Weltgrenze beschnitten) mit mtime 0 und Größe 0. Der Bot behandelt sie als „vielleicht erzeugt“.

**`world.macro`** (`rx`, `rz`: Regionskoordinaten, Region = 512×512 Blöcke = Chunks `rx*32 … rx*32+31`; die Region muss die
Weltgrenze schneiden, sonst `BOUNDS`). Nutzlast: `cell:32, n:16, palette[]` (Biom-Keys) und die Arrays `gen, ground, wet,
depth, rough, tree, built, biome, claim` mit **genau 256** Einträgen, Index `j*16+i` (`i` Zelle in X, `j` in Z). Zelle
`(i,j)` deckt die Blöcke X `rx*512+i*32 … +31`, Z `rz*512+j*32 … +31` ab und wird durch **einen** Chunk
(`rx*32+2i+1`, `rz*32+2j+1`) vertreten, aus dem 4×4 Säulen bei den lokalen Offsets 2, 6, 10 und 14 gelesen werden:

| Array | Wert |
| --- | --- |
| `gen` | 0 = Chunk nicht erzeugt, 1 = gelesen, 2 = vor der Deadline nicht erreicht oder nicht lesbar (Antwort bleibt `ok`). Bei 0 und 2 sind alle anderen Arrays 0 |
| `ground` | gerundeter Mittelwert der 16 Bodenhöhen (Boden unter Bäumen) |
| `wet` / `tree` / `built` | Prozent (0–100) der Säulen mit Wasser über dem Boden / mit Kronenhöhe > 2 / deren oberster Block von Menschen stammt (Bretter, Stufen, Zäune, Türen, Ziegel, Glas, Wolle, Beton, glasierte Terrakotta, Fackeln, Laternen, Werkbänke, Öfen, Truhen, Betten, Regale, Ackerboden, Pfad, Heu, Bruchstein, Leitern, Schienen …). Natürliches (Gras, Erde, Sand, Sandstein, Terrakotta, Stein, Tiefenschiefer, Schnee, Eis, Laub, Stämme, Pilzblöcke, Wasser) zählt nicht |
| `depth` / `rough` | größte Wassertiefe `waterY − ground + 1` / `max(ground) − min(ground)`, je 0–255 |
| `biome` | Index in `palette`: das häufigste Biom am Boden der 16 Säulen |
| `claim` | Claim-Prüfung an der Chunk-Mitte (`cx*16+8`, `cz*16+8`) auf Boden-Y: 0 erlaubt, 1 geschützt, 2 unbekannt; eine Claim-Aufnahme je Anfrage |

**`world.columns`** (`minX, minZ, maxX, maxZ` inklusiv, `step` ∈ {1, 2, 4, 8}). Breite `⌊(maxX−minX)/step⌋+1`, Tiefe analog;
Zelle `(i,j)` ist der Block `(minX+i*step, minZ+j*step)`, Index `j*width+i`. Grenzen (sonst `LIMIT`): Spannweite ≤ 1023 je
Achse, Breite·Tiefe ≤ 16.384 und höchstens 256 verschiedene Chunks. Praktisch sind das Schritt 1 bis 128×128 Blöcke und
Schritt 2–8 bis etwa 256×256 Blöcke; am besten chunk-ausgerichtet, denn ein unausgerichtetes Fenster berührt mehr Chunks
und darf dafür einige Zellen weniger umfassen. Das Fenster muss die Weltgrenze schneiden, sonst `BOUNDS`.
Nutzlast: `minX, minZ, width, depth, step, palette[], ground[], water[], biome[], canopy[], known[]` (je `width*depth`
Einträge). `water` ist die Y der obersten Wasser- oder Eisfläche, `-32768` ohne Wasser; `canopy` = Oberkante − Boden
(0–255), nur bei Bewuchs und ohne Wasser; das Biom gilt auf Boden-Y. `known:1` heißt: Chunk vorhanden und gelesen. Sonst
(auch vor der Deadline nicht erreicht) gilt `known:0`, Boden 0, Wasser −32768, Biom 0, Krone 0, und die Antwort bleibt `ok`.

*Säulensemantik* wie `scanColumn` in `packages/bot-client/src/giga/read.ts`: von der höchsten Y abwärts Luft überspringen;
Wasser (Wasser, Blasensäule, Eis, Frosted Ice, zusätzlich Seetang, Seegras und Lava wie `WATERY` im Bot) setzt die Wasserfläche
beim ersten Treffer, Bewuchs (`GROWTH` aus `packages/masterplan/src/terraform.ts`: Stämme, Laub, Gras, Blumen, Pilze …)
wird übersprungen, der erste andere Block ist der Boden. Eine Säule ohne Boden meldet die Mindesthöhe der Welt.

**`world.pregen`** (`x, z` Mitte, `radius` 64–2048; außerhalb davon `LIMIT`, eine Mitte außerhalb der Weltgrenze `BOUNDS`).
Voraussetzung sind `build.enabled` und kein Pausezustand (sonst `PAUSED`) sowie ein aktives Chunky (sonst `UNLOADED`,
„Chunky is not installed“). Der Server sendet als Konsole nacheinander `chunky world <Welt>`, `chunky center <x> <z>`,
`chunky radius <r>`, `chunky shape circle`, `chunky pattern concentric`, `chunky start`. Weniger als 120 s nach der letzten
angenommenen Anfrage antwortet er `LIMIT` („pregen cooldown“; nur im Speicher, damit keine Schleife den Task neu
startet). Nutzlast: `x, z, radius, started:true`; `started` heißt: Befehle angenommen, nicht: Erzeugung abgeschlossen.

*Laufzeit von `macro` und `columns`:* Chunks werden nur mit `getChunkAtAsync(cx, cz, false)` gelesen, also **nie erzeugt**
und ohne Chunk-Ticket gehalten, in Wellen von höchstens 32 (bei Schritt 1: 8) offenen Anfragen. Gelesen wird auf dem
Hauptthread mit höchstens 8 ms je Tick. Deadline `min(Anfrage, jetzt + 8 s)` (`macro`) bzw. `+ 9 s` (`columns`); unter
`minimum-tps` antwortet die Bridge mit `LIMIT`. Eine Bridge ohne `world.*` antwortet nicht im world-Format: `worldQuery`
meldet dann `INTERNAL` (Schemafehler) oder `TIMEOUT`, und der Bot behandelt die Funktion als nicht verfügbar.

## Frontier v1

`frontier` bestätigt den eingeloggten Survival-Spieler in der erwarteten Welt innerhalb von vier
Blöcken. `assist` und `inscribe` sind **Schreiboperationen** mit Punkt-Bounds, `material` und
bei Schildern vier Klartextzeilen `lines` (je 15 Zeichen). Sie laufen auf dem Paper-Hauptthread
bei höchstens sechs Blöcken Distanz auf freier, gestützter Position. Ein vorhandenes Standard-Item
wird abgezogen. Diese Aktionen sind wie Spieleraktionen nicht im Batch-Undo-Journal.
`settlement_lore` speichert Ereignisse, keine Chatnachrichten. `ai_bot` schreibt den öffentlichen
Status mit 180 Sekunden TTL. `repair` im Auftrag begrenzt Nacharbeiten auf zwei erneute Durchläufe.

## Siedlung und Bauaufträge v1

`ArchitecturalCharterSchema` v1 enthält die frei benannte Siedlung, Identität, Standortbegründung,
begrenzte Formparameter und `eraPalettes` mit Primärmaterial, Akzent, Straße und Licht für vier
Epochen. Die Gründung bindet das Schema an beobachtete Rohstoffe und `minecraft-data("1.21.4")`.
`settlement_state`, `districts`, `city_chronicle` und `blueprint_metrics` verwenden einen Scope aus
Welt und Grenzen. `settlement_work` hält je Scope einen `PhysicalProjectSchema`-Auftrag mit bis zu
4096 absoluten Positionen. Auftrag, aktives Projekt und Zellenstatus werden gemeinsam geschrieben.
Die einzelnen `build.apply`-Pakete des Siedlungsloops umfassen mehrere Schichten mit bis zu 512 Zielen
in Bauphasen bzw. 96 sonst, höchstens 512 X/Z-Spalten und 65.536 Positionen im Rücklesevolumen.
Blöcke dürfen volle Blockzustände tragen (`minecraft:oak_stairs[facing=north,half=bottom,shape=straight]`);
die schnelle Rücklesung vergleicht Basisnamen und Bodenvarianten, die Abnahme vergleicht
auch beobachtbare Orientierungen. `landmark` (`id`, `name`, `phase`, `phases`) bezeichnet
eine Phase. `architect_meta` hält den Gesamtplan unter `<scope>landmark` und kodierte
Geländephasen unter `<scope>landmarkSiteN`. Es läuft nur ein Auftrag pro Scope.
Nach der letzten Phase prüft der Bot das ganze Werk live. Fehlende Blöcke bekommen
höchstens einen Reparaturauftrag; bleiben Ziele fehlend oder unbestätigt, gilt das Werk als Teilbau.
Eine spätere Nachprüfung eines Teilgartens kann unter derselben `landmark.id` einen
`purpose=garden-replant`-Auftrag auslösen. Die Historie `<scope>landmarks` speichert
bei neuen Einträgen `id` und `rotation`. Ältere Rezepte müssen mitsamt der Drehung
eindeutig zur archivierten Geometrie passen. Nur freie Stellen mit passendem Boden
erhalten Einzelpflanzen, mit `expectedMaterial` auf den gelesenen Luftblock.
Bei unbekannten Positionen bleibt die frühere Maske erhalten. Erst ohne Restziele
und unbekannte Positionen wechseln Archiv und neun Teilparzellen gemeinsam auf
`active` bzw. `built`. Neue Bildaufträge tragen eine `revision`; verspätete
Antworten für die frühere Maske derselben ID ändern die neue Prüfung nicht.
Forge-Aufträge speichern Rezept, vermessene Profile und temporäre Stützen als `landmark.kind=forge`.
`world_constructs` speichert komprimierte Positions- und Materialmasken, `world_surveys` vermessene
Geländekacheln. `version=legacy-recipe` kennzeichnet importierte Einzelparzellen: Nur passende
Rezepte aus `<scope>house:i,j` mit bestätigter Identität und vollständig geladenem Sollbereich
liefern beobachtete Blöcke für die Maske. Beim Rückbau müssen sämtliche Phasen zusammen
vollständig bestätigt sein; bei Lücken
bleibt die Ursprungsmaske erhalten. `world_renewals` enthält die exakten Wiederholungsphasen
einschließlich der geplanten Restmaterialien einer Ruine. Der v3-Auftrag unter `<scope>details`
behält die Job-ID und setzt mit neuer Request-ID beim ersten unbestätigten Detail fort.
Weitere Tabellen und Schlüssel: [Unleashed](../ARCHITECTURE_UNLEASHED.md).
Der Katalog enthält `.schem` und JSON-Manifest mit gemeinsamer SHA-256-Kennung.

`action_claim` ist ein lesender Bridge-v1-Aufruf mit identischem `min` und `max`. Die eine
Terrain-Spalte bewertet exakt diese Höhe, auch bei Luft. Nur eine frische, passende Antwort mit
`allowed` erlaubt die physische Aktion. Fehlende Baufreigabe oder Pause sperren den Aufruf.

## Isolierter Planner v1

Die nachfolgenden Planner-, Blueprint-, Verifier- und Test-Executor-Verträge betreffen
die isolierten Werkzeuge, nicht den produktiven `SettlementLoop` oder seine Zeitvorgaben.

`CityPlanner.tick` erhält betreiberseitig registrierte Templates mit Originalbytes und erlaubten Rotationen, benannte Anker und Paletten, vollständige aktuelle Terrain-/Volumen-Snapshots sowie eine Budget-Gateway- und eine persistente Store-Schnittstelle. Das Modell liefert ausschließlich ein striktes JSON-Objekt `{schemaVersion:1,templateId,anchorId,rotation,paletteId}`; unbekannte Felder, doppelte Schlüssel, unbekannte IDs und nicht registrierte Rotationen werden abgelehnt. Die semantische Karte enthält maximal 8×8 aggregierte Zellen ohne absolute Koordinaten, Weltname oder einzelne Claims. Vorschlagstext und Chroniktext werden nicht übertragen; nur exakt erkannte Kategorien (`park`, `house`, `road`, `garden`) und die Anzahl letzter Chronikeinträge. Sämtliche Vorschläge bleiben unverbindlich.

Der persistente Store gibt atomar höchstens einen globalen Tick je 20 Minuten frei, auch über Neustarts und konkurrierende Instanzen. Ein Tick darf höchstens drei einzeln über das Budget-Gateway abgerechnete Modellaufrufe enthalten. Ausschließlich strukturierte Verifier-Fehlercodes (höchstens 16) gehen in die nächste Umplanung; keine Nachrichten oder Koordinaten. Antwort (2 KiB), Prompt (16 KiB), Tokenzahl und Aufrufzeit (15 s) sind begrenzt. Eine bereits bestehende Reservierung berechtigt nicht zu einem erneuten Tick. Bei Fehler wird die Reservierung pausiert; nach Crash ist eine explizite Betreiber-Recovery nötig, keine automatische Wiederholung. Ausschließlich pausierte Projekte ohne gespeicherten Job kann der Betreiber explizit mit `abandonUnplannedProject` aufgeben; ihre ID bleibt verbraucht.

Nur das Ergebnis des echten `verifyPlan` mit passendem, nicht abgelaufenem Approval wird als Verifier-Job-JSON mit originalem `job.planHash` persistiert. Der Hash ist nicht `sha256(JSON.stringify(job))`. Ausgabe und Store sind keine Executor-Aktivierung; die bestehende Executor-Test-API v1 ist kein Adapter für Verifier-Jobs v2. Vor jeder späteren Aktion bleibt die frische Live-Prüfung verpflichtend. Chronikeinträge entstehen nur aus einer injizierten vertrauenswürdigen Quelle bestätigter Executor-Ergebnisse, nicht aus Modell- oder Chatdaten; eine produktive Bestätigungsintegration besteht noch nicht. Der feste Text lautet `Project completed.`, niemals roher Executor-Text; IDs, Hashes und Zeitstempel sind privat. Einträge sind für die Lebensdauer der Datenbank unveränderbar und nicht einzeln löschbar. Zur Stilllegung müssen Betreiber Zugriffe stoppen und Datenbank, WAL/SHM und Backups gemäß Richtlinie sicher vernichten. Das zerstört den Replay-Schutz; eine neue Datenbank darf ohne unabhängige dauerhafte Replay-/Identitätsmigration nicht wieder mit der alten Executor-Historie verbunden werden.

## Deterministischer Verifier v2 (Meilenstein 4)

`packages/verifier` nimmt ausschließlich ein validiertes Blueprint-Paket, die unveränderten UTF-8-JSON-Dateibytes von `blueprint.json` und `voxels.json` (zusammen maximal 2 MiB), vollständige Terrain-/Volumen-Snapshots derselben Welt und Aufnahme, eine explizite Block-Whitelist, eine separat konfigurierte Whitelist bestätigter Vollblock-Supports, eine Materialinventur, freigegebene Straßen-Zielblöcke und eine vertrauenswürdig konfigurierte Actor-ID entgegen. Die Support-Whitelist ist Betreiberkonfiguration, keine Template-/LLM-Angabe; Namen mit bekannter nichtvoller Collision-Form bleiben zusätzlich ausgeschlossen. Der Verifier parst beide Dateien erneut, vergleicht sie mit dem expandierten Paket und verlangt exakt die von `compile-blueprints` erzeugte JSON-Serialisierung (Blueprint eingerückt mit zwei Leerzeichen, beide Dateien mit abschließendem LF); so werden auch doppelte JSON-Schlüssel zurückgewiesen, bevor der Bytehash verwendet wird. `templateId` muss exakt der Blueprint-ID entsprechen. `templateHash` ist SHA-256 über die Domain `festasai:verifier-template-v2`, gefolgt von längenpräfixierten Originalbytes in fester Reihenfolge `blueprint.json`, `voxels.json`. Unbekannte Felder, Schemafehler, unvollständige Snapshots und unzulässige Zeit-/Größenwerte werden abgelehnt; bei ungültigen Terrain-/Volumen-Inhalten liefert der Verifier einen strukturierten Fehlerreport ohne Freigabe, sofern der Snapshot-Header selbst parsebar ist. Ungültige Header werden ohne Freigabe als Schemafehler verworfen. Er expandiert Rotation und Palette deterministisch, prüft jede Modell-/Generierungsposition gegen inklusive Snapshot-Bounds, vollständige `allowed`-Claims, Block-Whitelist, Verbotsliste und Volumenbelegung und berechnet den Materialbedarf erneut aus den tatsächlichen Operationen.

Die v2-Job- und Report-Schemas in `packages/verifier/src/index.ts` sind strikt. `job.operations` ist lückenlos ab Sequenz 0 und enthält `position`, `support`, `expectedBefore`, `desiredAfter`, `purpose` und `expectedCells` (alle automatisch veränderten Zusatzblöcke einer Operation). Ein fehlgeschlagener Report darf einen leeren Kandidatenplan enthalten, hat aber niemals eine Approval. Eine Freigabe entsteht ausschließlich bei leerer Fehlerliste und bindet `jobId`, RFC-8785-SHA-256-Planhash, unveränderten Template-Bytehash, `snapshotId`, `claimRevision`, Actor-ID und Ablaufzeit (höchstens fünf Minuten). Der Planhash lässt nur `planHash` und `approvalExpiresAt` aus. Diese Freigabe ist ein interner Preflight-Vertrag, keine Signatur und keine Benutzer-/Produktionsautorisierung; sie aktiviert keinen Executor.

Fundamente werden nur als begrenzte Auffüllung mit bestätigter Luft und zulässigem Support erzeugt (Standardtiefe vier, Konfigurationsmaximum 16); Zwischenschichten werden als `grading`, die oberste Lage als `foundation` ausgegeben, höher liegendes Gelände wird nicht abgetragen. Wege werden für höchstens 128 `entrance`-Connectoren mit deterministischem A* (höchstens 8.192 erweiterte Knoten je Tür) zu einem in den Live-Snapshots bestätigten Road-Block gesucht. Das Connector-`facing` zeigt vom unteren Türblock nach außen; dieser Türblock muss eindeutig im Modell gefunden werden. Wasser, unbekannte/gesperrte Zellen, fehlende Stütze, mehr als ein Block Höhenänderung, unzureichende Kopffreiheit und nicht erreichbare Türen blockieren. Bereits geprüfte Bottom-Slabs werden wiederverwendet, nicht erneut platziert oder gezählt. Platzierungen über vier Blöcke relativ zum Anchor benötigen geprüfte, temporäre `minecraft:scaffolding`-Stützen, die nach allen Bauoperationen in umgekehrter Reihenfolge entfernt werden; jede Struktur muss auch nach deren Entfernung dauerhaften Support haben. Sämtliche generierten Operationen durchlaufen dieselben Bounds-, Claim-, Kollisions-, Support-, Whitelist- und Materialprüfungen wie Template-Blöcke.

Terrain- und Volumen-Snapshots müssen dieselbe `snapshotId`, `claimRevision`, Bounds und Capture-Zeit besitzen und dürfen bei Preflight höchstens 60 Sekunden alt sein. Vor **jeder** physischen Aktion muss der Executor `assertActionAllowed` oder eine gleichwertige Schnittstellenprüfung aufrufen und einen neuen, maximal fünf Sekunden alten Live-Cell-Snapshot über die Read-only-Bridge liefern, einschließlich einer Live-Abfrage der Supportzelle (falls vorhanden), aller `expectedCells` und des bestätigten Operationspräfixes. `confirmedThroughSequence` muss der Executor aus dem dauerhaft persistierten, lückenlosen `job_operations.observed_state`-Präfix ableiten; ein vom Aufrufer ungeprüft behaupteter Wert ist keine Bestätigung. Die Prüfung bindet Aktion/Sequenz und Actor an den Job, verlangt eine neue Snapshot-ID, eine Approval mit passenden Plan-, Template-, Snapshot- und Claim-Bindungen sowie im Live-Snapshot die zur Freigabe passende Claim-Revision, `loaded=true`, `claim=allowed`, Bounds-Einhaltung und `state === expectedBefore`; Support und automatisch veränderte Zellen müssen ebenfalls geladen, claim-erlaubt, bounds-geprüft und im erwarteten Vorzustand sein. Ablauf oder jede Abweichung stoppt fail-closed. Zwischen Verifier und produktivem Executor besteht noch keine Aktivierung. Vor Freigabe ist die Integration gegen reale Proxy-/Paper-Versionen, Claims, Neustarts und Aktionsfehler erforderlich; der Verifier allein ändert keine Welt.

## Offline-Blueprints v1 (Meilenstein 3a)

`npm run blueprints:compile -- --config ./config.json` liest Sponge `.schem` v2/v3 aus `packages/city-planner/blueprints/raw_imports/` und schreibt je gültiger Eingabe `catalog/<id>/blueprint.json`, `voxels.json` und `provenance.json` unter `blueprints/`. Die verpflichtende Konfiguration enthält `blockAllowlist` (Blocknamen, einschließlich `minecraft:air`) und `sourceAllowlist` (exakte HTTPS-Quellen-URLs ohne Zugangsdaten, Query oder Fragment); optional ist `blockFallbackMap`. Zu `haus.schem` gehört `haus.schem.meta.json` mit `{"schemaVersion":1,"author":"…","source":"https://…","license":"CC-BY-4.0","sha256":"…"}`. Zugelassen sind `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0` und `MIT`; der Operator muss Herkunft und Lizenz tatsächlich prüfen. Der SHA-256-Hash bindet die Eingabedatei, belegt aber selbst keine Lizenz. `<id>` ist der Dateiname ohne Endung (`[a-z0-9][a-z0-9_-]*`, max. 80 Zeichen). Der Import ist offline und verarbeitet höchstens 128 Dateien, 2 MiB pro Eingabedatei, 8 MiB entpacktes NBT und 65.536 Voxel pro Modell. Ein fehlerhafter Import liefert einen Fehlerstatus und ersetzt sein bestehendes Paket nicht; bereits kompilierte andere Pakete bleiben bestehen. v3 liest die Blockpalette aus `Blocks.BlockPalette` (Spezifikation) oder dem verbreiteten Alias `Blocks.Palette`; fehlen beide oder sind beide vorhanden, wird abgelehnt. Auch ungenutzte Paletteneinträge werden validiert.

- `blueprint.json`: `schemaVersion: 1`, `id`, `protocolVersion: "1.21.4"`, `connectors`, `functionalAnchors`, `billOfMaterials`. Connector-Typen: `entrance` und `road_socket`, jeweils mit `position` und Kardinal-`facing`; bei `entrance` zeigt `facing` aus der unteren Türhälfte nach außen. Ankerrollen: `storage_chest` und `workstation_idle`, jeweils mit `position`. Keine Schildertexte, Entitäten, Inventare, Biome oder BlockEntity-Rohdaten im Paket.
- `voxels.json`: `schemaVersion: 1`, `size: [widthX,heightY,lengthZ]`, `voxels: [{state, autoGeneratedPart?}, …]`. Alle Positionen sind lokal und beginnen bei null; Sponge-`Offset` wird nicht auf BlockEntity-Positionen angewandt. Indexfolge: X, dann Z, dann Y. `state` hat einen Namespace und alphabetisch sortierte Properties; fehlende Werte werden aus den Registry-Defaults ergänzt. Sekundärteile validierter Türen, Betten und hoher Pflanzen bleiben mit `autoGeneratedPart: true` im Sollmodell, werden aber weder platziert noch als Material gezählt. Doppel-Slabs zählen als zwei Items.
- Marker stehen auf Wand- oder stehenden Schildern. Die Vorderseite (`front_text.messages`) bzw. `Text1`–`Text4` wird als Text gelesen; `[AI:DOOR]`, `[AI:PATH]`, `[AI:DEPOT]` und `[AI:IDLE]` werden zu Metadaten. Jede `[AI:*]`-Markierung, auch eine unbekannte, ersetzt das Schild durch Luft. Der Connector bleibt an der Schildposition. Für `[AI:DOOR]` ist `groundOffsetY` die lokale Y-Koordinate der unteren Türhälfte (begehbare Schwelle): in der Schildspalte oder hinter dem Wandschild bzw. seitlich neben einem stehenden Schild, auf dessen Höhe bis zwei Blöcke darunter. Keine oder mehrere passende Schwellen werden abgelehnt. Stehende Schilder werden auf die nächste Kardinalrichtung gerundet; Template-Autoren müssen die Entrance-Richtung so wählen, dass sie aus der Tür hinausweist.
- Optionales `blockFallbackMap` ersetzt nur in 1.21.4 unbekannte Namen einmalig. Eigenschaften müssen auch am Ziel gültig sein; beide Namen müssen zugelassen sein. Die Verbotsliste gilt vor und nach jedem Tausch. Ein genutzter unzulässiger Block wird mit seiner lokalen Koordinate gemeldet.
- Rotation ist im Uhrzeigersinn um Y, mit erneuter Normalisierung auf null. Richtungs-Properties und Markierungen rotieren mit; Treppen-Links/Rechts und Türscharniere bleiben bei einer Rotation unverändert (keine Spiegelung). `PaletteSwapper` ersetzt Namen ohne Kaskaden, validiert die erhaltenen Properties und berechnet die Materialliste neu.
- `BuildSequence` v1 enthält `steps` mit `position`, `state`, `phase` und `support` (Kontaktposition, ggf. außerhalb des Modellvolumens). Strukturschichten laufen von unten nach oben; innerhalb einer Schicht wird von schon vorhandenen Kontakten aus traversiert. Danach folgen Schwerkraftblöcke und zuletzt Blöcke mit vorgeschriebenen Trägern. Der Aufrufer übergibt bekannte Vollblock-Träger explizit, z. B. Boden bei Y = −1; unklare Kontakte werden nicht angenommen. Die Sortierung ist konservativ, nutzt volle Kollisionsblöcke als Träger und lehnt nicht modellierte Substrate ab. Ein Doppel-Slab ist ein Sollzustand mit zwei benötigten Items, keine einzelne zugesicherte Interaktion. Der Vertrag ist kein Executor-Job und kein Live-Preflight.

## Vorlagenbibliothek und Stil-Briefs v1

`generateTemplate` erstellt deterministische Offline-Vorlagen für Häuser, Türme, Brücken, Brunnen, Gärten, Laternen, Zäune, Wege und Bänke. Eingaben sind beschränkte Typen, Stil und Maße; generierte Metadaten tragen `NOASSERTION`, keine behauptete Fremdlizenz. `TemplateRegistry` hält höchstens 32 Vorlagen im Speicher und liefert Metadaten sowie die an den Verifier gebundenen Template-Bytes für `CityPlanner`. Importierte Pakete und ihre Provenienz müssen aus vertrauenswürdiger Operator-Konfiguration stammen; aus einem dekodierten Paket allein kann der ursprüngliche Datei-Hash nicht erneut bewiesen werden. Registrierung ist keine Baufreigabe.

`importLicensedSchematic` erwartet vertrauenswürdig konfigurierte Host- und Block-Allowlisten, Lizenz, Autor, HTTPS-Quelle und SHA-256; es begrenzt Größe und Zeit, lehnt Redirects und nichtöffentliche Adressen ab und bindet die Verbindung an die geprüfte Adresse. Keine Query, Credentials oder Fragmente sind erlaubt. Die statische Blockprüfung ersetzt nicht die dynamischen Paper-Prüfungen. Der rohe `importSchematic`-Decoder ist keine Lizenzprüfung und darf nicht als lizenzgeprüfte Katalogaufnahme verwendet werden.

`generateStyleBrief` liefert über das Text-Budget-Gateway ausschließlich v1-Enums für Name, Palette, Proportion, Dachform und Details. Die Ausgabe ist unverbindlich und enthält keine Koordinaten oder Aktionen. Grounding gibt es separat im produktiven Studio, nicht in diesem Werkzeug. Der aktuelle Verifier fordert Außentüren; türlose Vorlagen werden deshalb weiterhin abgelehnt und erhalten keine Freigabe.

## Isolierte Executor-Testaufträge v1 (Meilenstein 3)

`TestExecutorJobSchema` und `TestExecutionApprovalSchema` in `packages/shared/src/executor.ts` sind getrennte, strikt versionierte Verträge; unbekannte Felder werden verworfen. Ein ausführbarer Job muss `testOnly: true`, `mode: "HYBRID_DEPOT"`, eine einzelne Welt und inklusive Bounds bis höchstens 65.536 Blöcke nennen. Höchstens 256 vollständige, lückenlose Operationen mit Position, face-adjacent Support, erwarteter Vorher- und gewünschter Nachher-Blockstate sind zulässig. Ausschließlich Einsetzen in Luft ist erlaubt; einzig `scaffold_removal` darf einen Block entfernen. Verbotene Zustände und Materialien, einschließlich TNT, Lava, Feuer, Command-Blöcken und Endkristallen, werden fail-closed abgelehnt. Materialbedarf muss die Platzierungen exakt abdecken; zusätzliche Materialentnahmen sind unzulässig.

Temporäre Gerüste sind ausschließlich `minecraft:scaffolding`, jede Platzierung muss eine spätere Entfernung haben, und Abbau erfolgt in umgekehrter Platzierreihenfolge. Platzierungen über vier Blöcke relativ zum Job-Anker müssen einen vorher platzierten Scaffold als Support nutzen. Bounds umfassen Depot, alle Aktions-/Supportpositionen und den vollständigen geprüften Laufweg. `FULL_SURVIVAL` ist kein erlaubter Executor-Modus.

`planHash` ist SHA-256 der kanonisch (RFC 8785) sortierten UTF-8-JSON-Repräsentation des vollständigen Testjobs ohne `planHash`. Die separate Approval bindet Job-ID, Hash, Welt, Operator und Ablaufzeit (maximal 15 Minuten); Ablauf während der Ausführung stoppt den Executor. Zusätzlich muss eine vertrauenswürdige lokale `TestApprovalPolicy` die exakte Job-ID/Hash-Kombination, Testwelt und Operator freigeben. Diese Policy wird injiziert, nicht aus Chat, LLM-Ausgabe, Job-Payload oder einem Produktions-Environment-Default abgeleitet. `startBotClient` aktiviert den Executor nicht.

Vor Materialentnahme, Bewegung und jeder Blockinteraktion liest `PaperBridgeWorldReader` aktuelle Block-/Claim-Snapshots. Claims müssen `allowed`, geladen und unter derselben `claimRevision` wie der Job sein; serverseitige Settlement-Bounds der Paper-Bridge gelten zusätzlich zu lokalen Job-Bounds. Jeder Laufweg (max. 256 Pathfinder-Knoten) wird vor Bewegung gegen Bounds und Claims geprüft; Pathfinder darf weder graben, platzieren noch Türen öffnen. Stale Snapshots, unbekannte/geschützte Claims, unzulässige Game-Mode, unerreichbare Depots, Materialmangel und Lease-/Approval-Verlust stoppen fail-closed.

## SQLite v3: Test-Executor und Wiederaufnahme (implementiert)

Die bestehende SQLite v2-Migration bleibt additiv. `executor_jobs` speichert den exakt freigegebenen Job-JSON-Payload und den Zustand; `executor_operations` hält pro Sequenz `pending`, `intent`, `confirmed` oder `conflict`. `executor_fence` vergibt monotone Fencing-Tokens; `executor_lease` hält einen einzelnen Eigentümer mit Ablaufzeit. Auch derselbe Owner kann keinen zweiten aktiven Lease parallel erwerben. Erwerb, Verlängerung und jede Zustandsänderung werden unter `BEGIN IMMEDIATE` bzw. mit Owner-/Token-Prüfung gegen einen aktuellen Lease ausgeführt. Neuere unbekannte `user_version`-Werte werden abgelehnt.

```sql
CREATE TABLE executor_jobs (
  job_id TEXT PRIMARY KEY, plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
  state TEXT NOT NULL CHECK(state IN ('executing','completed','paused')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE executor_operations (
  job_id TEXT NOT NULL REFERENCES executor_jobs(job_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  state TEXT NOT NULL CHECK(state IN ('pending','intent','confirmed','conflict')),
  observed_state TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(job_id, sequence)
);
CREATE TABLE executor_fence (id INTEGER PRIMARY KEY CHECK(id=1), token INTEGER NOT NULL CHECK(token >= 0));
CREATE TABLE executor_lease (
  id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, fencing_token INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL
);
```

Der SQLite-Lease läuft nach 30 Sekunden ab und wird alle 10 Sekunden erneuert. Er ist lokal-durable und fencing-fähig, aber keine verteilte Redis-Lease und kein Nachweis für Mehrmaschinenbetrieb. Der Bot wartet mindestens eine Sekunde zwischen bestätigten Blockaktionen.

Vor dem Senden einer physischen Aktion wird `intent` dauerhaft gespeichert. Danach wartet der Executor auf den tatsächlichen Live-Blockstate, bevor er `confirmed` checkpointed. Nach Neustart vergleicht er zuerst den aktuellen Zustand: gewünschter Zustand → bestätigen und nicht wiederholen; identischer Vorzustand → nur bei weiterhin gültiger Freigabe erneut versuchen; jeder andere Zustand oder Lease-/Claim-/Boundsfehler → `conflict`/Pause. Depotentnahmen werden anhand des verbleibenden Bedarfs und real beobachteten Inventars fortgesetzt. Weltaktion und SQLite sind nicht atomar; es besteht ein Aktions-/Checkpoint-Fenster und es wird keine Exactly-once-Garantie behauptet.

Die Präsenz liest ausschließlich lokal aus SQLite: `getActiveExecutorJob` liefert nur genau einen schema-validen Executor-Job im Zustand `executing`, solange ein nicht abgelaufener Lease existiert. Das ändert weder SQLite v3 noch aktiviert es einen Executor oder liest zusätzliche Redis-Keys. Der Präsenz-Pathfinder sucht höchstens acht Blöcke nach sicherem trockenem Boden und folgt einem aktiven Job nur innerhalb seiner Bounds und bis höchstens 64 Blöcke Entfernung; Abbauen, Platzieren und Türenöffnen bleiben deaktiviert. Ohne sicheren/erreichbaren Weg wird gestoppt. Eine feste Statusmeldung wird höchstens alle fünf Minuten gesendet. Ein ausstehender Serverwechsel darf nach erfolgreichem Senden des Route-Befehls durch ein Mineflayer-`respawn`-Event oder eine exakte Systemmeldung bestätigt werden; Spielerchat ist kein Routing-Signal.

## Gigabuild-Zustand (`giga_projects`, additiv in SQLite v3)

Quelle: `packages/bot-client/src/database.ts`, `giga/types.ts`. Die Tabelle wird mit `CREATE TABLE IF NOT EXISTS` angelegt, die
`user_version` bleibt 3. Es gibt keinen neuen Redis-Key und keine neue Bridge-Operation: Pakete sind normale
Landmark-Aufträge (`kind: giga`).

```sql
CREATE TABLE giga_projects (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL,
  status TEXT NOT NULL,            -- scouting | planning | building | complete | abandoned
  name TEXT NOT NULL,
  meta TEXT NOT NULL,              -- GigaMeta (JSON, klein, wird oft geschrieben)
  plan TEXT NOT NULL DEFAULT '',   -- MasterPlan (JSON, gepackt), nur bei neuer Fassung geschrieben
  terrain TEXT NOT NULL DEFAULT '',-- Heightfield (zlib, base64)
  raster TEXT NOT NULL DEFAULT '', -- PlanRaster nach der Geländeanpassung (zlib, base64)
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX giga_projects_scope ON giga_projects (scope, status);
```

`GigaMeta` (`v:1`) hält Stufe (`scout, concept, revise, verify, fit, build, done`), Heimat, Zentrum, Seed, Archetyp, Baukasten,
Erkundungsfortschritt (`scout.waypoints/next/rejected/tries`), Atelier (`round, rounds[], bestScore, step, llmCalls, paid,
waitUntil, waits, knobs, thoughts`), Kachelzustand (`tiles.state`: je Zeichen `.` offen, `d` fertig, `p` teilweise, `s`
nichts zu bauen), die laufende Kachel (`current`), bei Fernwegen `leg` (`to, parent, ordinal, kit, end, retried, router, why, wet`: Ziel, Elternprojekt,
Nummer in der Kette, Baukasten, Endpunkt der geplanten Etappe, der Zeitpunkt des letzten zusätzlichen Versuchs und die Router-Version, mit der er gemacht wurde (fehlt: 1), was eine
aufgegebene Etappe aufhielt – `water`, `cliff`, `both` oder `none` – und ob ihr Start im Wasser lag; beides wird gelöscht, sobald die Etappe geplant ist) und bei großen
Projekten `timing` (`planned`, `done` in Millisekunden: wann der Plan freigegeben und wann die letzte Kachel gesetzt wurde; die
Gründung ist `created_at` der Zeile). `parseMeta` lehnt unbekannte Fassungen ab; ein
beschädigter Zustand beendet das Projekt als `abandoned`, nie die Schleife.

Weitere Schlüssel in `architect_meta`: `<scope>gigaLessons` (`GigaLessons`, höchstens 60 000 Zeichen), `<scope>gigaNext`
(frühester Beginn des nächsten Projekts) und für das laufende Paket `<scope>landmark` plus `<scope>landmarkSite{n}`
(je 3 800 Blöcke, höchstens 60 Chunks; größere Kacheln werden geteilt). Ein Paket schreibt weder die Zellentabelle noch
das Weltarchiv der Stadt.

`ConstructFootprint` (Weltarchiv-Karte für den Atlas) kennt die optionalen Felder `title` und `story`; der Atlas zeigt sie
als Beschriftung und Beschreibung. Neue Atlas-Arten: `giga` („Großprojekt“, Fläche) und `fernweg` (Linie).

## Redis: Keys, Lebensdauer und Transport

| Key/Channel | Typ / Zugriff | Zweck |
|---|---|---|
| `festas:ai:rpc:requests` | Stream, Bot schreibt, Bridge liest Consumer Group `bridge` | begrenzte RPC-Anfragen |
| `festas:ai:rpc:reply:<requestId>` | String, Bridge schreibt, Anfrager liest; TTL v1 60 s, `build.*` 600 s | eine Antwort je Anfrage |
| `festas:ai:snapshot:<snapshotId>` | String, Bridge schreibt, interne Leser; TTL 60 s | Terrain- oder Volumen-Snapshot |
| `festas:ai:lease:executor` | String, für spätere verteilte Koordination reserviert | Meilenstein 3 nutzt SQLite als alleinige Executor-Lease-Quelle; Redis-Lease wird hier nicht aktiviert |
| `festas:ai:public_status` | String, Status-Publisher schreibt, Website-Adapter liest; TTL 180 s | ausschließlich öffentliche Projektion |

Es gibt keinen öffentlichen Redis-Port und keine Redis-basierte, allein dauerhafte Bau-Queue: SQLite ist Source of Truth. Redis-Streams dienen nur RPC; Nachrichten enthalten JSON im Feld `payload`. XACK erst nach vollständiger Bearbeitung/Antwort; verwaiste Einträge mit XAUTOCLAIM zurückholen, begrenzt trimmen und IDs deduplizieren. Consumer dürfen bei fehlender Antwort/Timeout nicht von Erfolg ausgehen. RPC ist at-least-once, nicht exactly-once. Snapshot-/Antwort-TTL ist kein Sicherheitsbeweis; vor Ausführung Claim- und Blockzustand erneut prüfen.

Die Paper-Bridge verwendet Consumer Group `bridge`, einen konfigurierten Consumer-Namen und
`festas:ai:rpc:lock:<requestId>` (`SET NX PX`, v1 10.000 ms, `world.*` 20.000 ms, `build.*` Build-Timeout plus
30.000 ms). RPC-Antworten sind auf 4.096 Bytes begrenzt (`world.*`: 900.000 Bytes), Snapshot-Blobs und v1-Anfragen
auf 1 MiB, Build-Anfragen auf 20 MiB. Der Stream wird nach 100 bestätigten Antworten
nur gekürzt, wenn die Gruppe keine Pending-Entries meldet. Der Prefix muss `festas:ai` sein.

RPC-Request: `{"schemaVersion":1,"requestId":"<uuid>","deadline":"<RFC3339>","operation":"terrain|volume|claims","bounds":{"world":"survival","min":[0,64,0],"max":[15,80,15]}}`. `operation` ist genau einer der drei Werte, nicht der dargestellte zusammengesetzte String. Response: `{"schemaVersion":1,"requestId":"<uuid>","status":"ok|error","snapshotKey":"festas:ai:snapshot:<uuid>","error":null}`. Bei `ok` ist `error` null und `snapshotKey` Pflicht; bei `error` ist `snapshotKey` null und `error` ein Objekt `{"code":"BOUNDS|CLAIMS_UNKNOWN|UNLOADED|LIMIT|TIMEOUT|INTERNAL","message":"<redacted>"}`. Auch hier sind `status` und `code` jeweils einzelne Enumwerte. Nur UUID-Keys und exakt zugehörige Antwort annehmen. Anfragen mit abgelaufener Deadline, anderer Welt, außerhalb der Whitelist, unzulässigen Volumen oder unbekanntem Claim-Status ablehnen. Defaults: maximal 16 Chunks bzw. 65.536 Blöcke/Anfrage, 1 MiB serialisierte Antwort, 5 s Deadline; bei Überschreitung explizit `LIMIT`, nicht abschneiden. Keine impliziten Chunk-Loads.

## JSON Schema

Der folgende JSON-Schema-2020-12-Katalog erfasst die ursprünglichen Lese-, Blueprint- und
Executor-Verträge v1 sowie Verifier-Job, Report und Approval v2. `schemaVersion` ist Pflicht.
Für Schreibnachrichten v2/v3 gelten die strikten Schemas in `packages/shared/src/build-bridge.ts`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://mc.festas-builds.com/schemas/ai-v2.json",
  "$defs": {
    "id": {"type":"string","format":"uuid"},
    "time": {"type":"string","format":"date-time"},
    "vec": {"type":"array","prefixItems":[{"type":"integer"},{"type":"integer"},{"type":"integer"}],"items":false,"minItems":3,"maxItems":3},
    "bounds": {
      "type":"object","additionalProperties":false,
      "required":["world","min","max"],
      "properties":{"world":{"type":"string","minLength":1,"maxLength":128},"min":{"$ref":"#/$defs/vec"},"max":{"$ref":"#/$defs/vec"}}
    },
    "terrain": {
      "type":"object","additionalProperties":false,
      "required":["schemaVersion","snapshotId","capturedAt","bounds","claimRevision","columns"],
      "properties":{
        "schemaVersion":{"const":1},"snapshotId":{"$ref":"#/$defs/id"},"capturedAt":{"$ref":"#/$defs/time"},
        "bounds":{"$ref":"#/$defs/bounds"},"claimRevision":{"type":"string","minLength":1,"maxLength":128},
        "columns":{"type":"array","maxItems":65536,"items":{
          "type":"object","additionalProperties":false,"required":["x","z","surfaceY","biome","waterY","slope","claim"],
          "properties":{"x":{"type":"integer"},"z":{"type":"integer"},"surfaceY":{"type":"integer"},"biome":{"type":"string","minLength":1,"maxLength":256},
            "waterY":{"type":["integer","null"]},"slope":{"type":"number","minimum":0},
            "claim":{"enum":["allowed","protected","unknown"]}}
        }}
      }
    },
    "volume": {
      "type":"object","additionalProperties":false,
      "required":["schemaVersion","snapshotId","capturedAt","bounds","claimRevision","palette","indices"],
      "properties":{
        "schemaVersion":{"const":1},"snapshotId":{"$ref":"#/$defs/id"},"capturedAt":{"$ref":"#/$defs/time"},
        "bounds":{"$ref":"#/$defs/bounds"},"claimRevision":{"type":"string","minLength":1,"maxLength":128},
        "palette":{"type":"array","minItems":1,"maxItems":65536,"uniqueItems":true,"items":{"type":"string","minLength":1,"maxLength":256}},
        "indices":{"type":"array","maxItems":65536,"items":{"type":"integer","minimum":0}}
      }
    },
    "job": {
      "type":"object","additionalProperties":false,
      "required":["schemaVersion","jobId","projectId","planHash","snapshotId","claimRevision","templateId","templateHash","bounds","anchor","rotation","palette","supportBlocks","operations","repairIteration","approvalExpiresAt"],
      "properties":{
        "schemaVersion":{"const":2},"jobId":{"$ref":"#/$defs/id"},"projectId":{"$ref":"#/$defs/id"},
        "planHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},"snapshotId":{"$ref":"#/$defs/id"},
        "claimRevision":{"type":"string","minLength":1,"maxLength":128},"templateId":{"type":"string","minLength":1,"maxLength":128},
        "templateHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},"bounds":{"$ref":"#/$defs/bounds"},
        "anchor":{"$ref":"#/$defs/vec"},"rotation":{"enum":[0,90,180,270]},
        "palette":{"type":"object","maxProperties":256,"additionalProperties":{"type":"string","pattern":"^[a-z0-9_.-]+:[a-z0-9_./-]+$"}},
        "supportBlocks":{"type":"array","minItems":1,"maxItems":256,"uniqueItems":true,"items":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z0-9_.-]+:[a-z0-9_./-]+$"}},
        "operations":{"type":"array","minItems":0,"maxItems":65536,"items":{"$ref":"#/$defs/operation"}},
        "repairIteration":{"type":"integer","minimum":0,"maximum":2},"approvalExpiresAt":{"$ref":"#/$defs/time"}
      }
    },
    "operation": {
      "type":"object","additionalProperties":false,"required":["sequence","position","support","expectedCells","expectedBefore","desiredAfter","purpose"],
      "properties":{"sequence":{"type":"integer","minimum":0},"position":{"$ref":"#/$defs/vec"},
        "support":{"oneOf":[{"$ref":"#/$defs/vec"},{"type":"null"}]},
        "expectedCells":{"type":"array","maxItems":4,"items":{"type":"object","additionalProperties":false,
          "required":["position","expectedBefore","desiredAfter"],
          "properties":{"position":{"$ref":"#/$defs/vec"},"expectedBefore":{"type":"string","minLength":1,"maxLength":512},
            "desiredAfter":{"type":"string","minLength":1,"maxLength":512}}}},
        "expectedBefore":{"type":"string","minLength":1,"maxLength":512},"desiredAfter":{"type":"string","minLength":1,"maxLength":512},
        "purpose":{"enum":["structure","foundation","grading","path","scaffold","scaffold_removal"]}}
    },
    "issue": {
      "type":"object","additionalProperties":false,"required":["code","message","position"],
      "properties":{"code":{"type":"string","minLength":1,"maxLength":64},"message":{"type":"string","maxLength":512},"position":{"oneOf":[{"$ref":"#/$defs/vec"},{"type":"null"}]}}
    },
    "linterReport": {
      "type":"object","additionalProperties":false,"required":["schemaVersion","jobId","planHash","snapshotId","claimRevision","passed","issues","materials"],
      "properties":{"schemaVersion":{"const":2},"jobId":{"$ref":"#/$defs/id"},"planHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},
        "snapshotId":{"$ref":"#/$defs/id"},"claimRevision":{"type":"string","minLength":1,"maxLength":128},"passed":{"type":"boolean"},
        "issues":{"type":"array","maxItems":256,"items":{"$ref":"#/$defs/issue"}},
        "materials":{"type":"object","maxProperties":256,"additionalProperties":{"type":"integer","minimum":0}}}
    },
    "verifierApproval": {
      "type":"object","additionalProperties":false,
      "required":["schemaVersion","jobId","planHash","snapshotId","claimRevision","templateHash","actorId","expiresAt"],
      "properties":{"schemaVersion":{"const":2},"jobId":{"$ref":"#/$defs/id"},"planHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},
        "snapshotId":{"$ref":"#/$defs/id"},"claimRevision":{"type":"string","minLength":1,"maxLength":128},
        "templateHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},"actorId":{"type":"string","minLength":1,"maxLength":128},
        "expiresAt":{"$ref":"#/$defs/time"}}
    },
    "liveActionSnapshot": {
      "type":"object","additionalProperties":false,
      "required":["snapshotId","capturedAt","world","bounds","position","state","claim","claimRevision","loaded","support","sideEffects"],
      "properties":{"snapshotId":{"$ref":"#/$defs/id"},"capturedAt":{"$ref":"#/$defs/time"},
        "world":{"type":"string","minLength":1,"maxLength":128},"bounds":{"$ref":"#/$defs/bounds"},
        "position":{"$ref":"#/$defs/vec"},"state":{"type":"string","minLength":1,"maxLength":512},
        "claim":{"enum":["allowed","protected","unknown"]},"claimRevision":{"type":"string","minLength":1,"maxLength":128},
        "loaded":{"type":"boolean"},
        "sideEffects":{"type":"array","maxItems":4,"items":{"type":"object","additionalProperties":false,
          "required":["position","state","claim","claimRevision","loaded"],
          "properties":{"position":{"$ref":"#/$defs/vec"},"state":{"type":"string","minLength":1,"maxLength":512},
            "claim":{"enum":["allowed","protected","unknown"]},"claimRevision":{"type":"string","minLength":1,"maxLength":128},
            "loaded":{"type":"boolean"}}}},
        "support":{"oneOf":[{"type":"null"},{"type":"object","additionalProperties":false,
          "required":["position","state","claim","claimRevision","loaded"],
          "properties":{"position":{"$ref":"#/$defs/vec"},"state":{"type":"string","minLength":1,"maxLength":512},
            "claim":{"enum":["allowed","protected","unknown"]},"claimRevision":{"type":"string","minLength":1,"maxLength":128},
            "loaded":{"type":"boolean"}}}]}}
    },
    "visionReport": {
      "type":"object","additionalProperties":false,"required":["schemaVersion","jobId","repairIteration","score","issues","imageCount","model"],
      "properties":{"schemaVersion":{"const":1},"jobId":{"$ref":"#/$defs/id"},"repairIteration":{"type":"integer","minimum":0,"maximum":2},
        "score":{"type":"integer","minimum":0,"maximum":100},"issues":{"type":"array","maxItems":32,"items":{"$ref":"#/$defs/issue"}},
        "imageCount":{"type":"integer","minimum":2,"maximum":3},"model":{"type":"string","minLength":1,"maxLength":128}}
    },
    "publicStatus": {
      "type":"object","additionalProperties":false,"required":["schemaVersion","updatedAt","state","project","progressPercent","chronicle"],
      "properties":{"schemaVersion":{"const":1},"updatedAt":{"$ref":"#/$defs/time"},"state":{"enum":["idle","planning","building","verifying","paused","offline"]},
        "project":{"type":["string","null"],"maxLength":120},"progressPercent":{"type":"integer","minimum":0,"maximum":100},
        "chronicle":{"type":"array","maxItems":10,"items":{"type":"object","additionalProperties":false,"required":["at","summary"],
          "properties":{"at":{"$ref":"#/$defs/time"},"summary":{"type":"string","maxLength":200}}}}}
    }
  }
}
```

Zusätzliche Invarianten: `min <= max` je Achse, Anfragen vollständig innerhalb der konfigurierten Bounds. `terrain.columns` enthält genau eine Spalte pro X/Z, keine Duplikate; `slope` ist maximaler absoluter Y-Unterschied zu einer direkt benachbarten Spalte, unbekannte Nachbarn verhindern Freigabe. `waterY` ist null oder die obere Wasseroberfläche. Ein `claims`-RPC liefert denselben `terrain`-Vertrag mit aktuellem `claim` je Spalte. Volume-Indizes laufen X zuerst, dann Z, dann Y; Länge entspricht exakt dem Bounds-Volumen, jeder Index liegt in der Palette. Unknown-/unloaded-Zellen werden niemals als Luft kodiert. Snapshot und Claim-Revision müssen aus einer konsistenten, zeitlich begrenzten Aufnahme stammen; andernfalls ablehnen. Die Bridge kennt alle erkannten Schutzsysteme, deren kombinierte Revision und deren Abdeckungsbereich; ein einzelnes `unknown` ist nicht baubar. Der Survival-Serverlog-Nachweis im Provider-Issue nennt Paper `26.2-112-c9e894d`, Lands `v8.1.0`, WorldGuard `v7.0.18+2392-fa605e6` und WorldEdit `v2.15.4-SNAPSHOT-1370+dd6a724`. Die Provider werden gegen `com.incredibleplugins:lands-api:8.1.0`, `com.sk89q.worldguard:worldguard-bukkit:7.0.18` und die von WorldGuard 7.0.18 referenzierte WorldEdit-API `com.sk89q.worldedit:worldedit-bukkit:7.4.0` kompiliert; diese APIs werden nicht in das Bridge-JAR eingebettet.

### Isolierter Lands-/WorldGuard-Provider-Test

1. In einer wegwerfbaren Testinstallation Paper `26.2-112-c9e894d`, Lands `v8.1.0`, WorldGuard `v7.0.18+2392-fa605e6` und die dazu installierte WorldEdit-/FAWE-Version bereitstellen. Die Bridge mit `gradle -p plugins/paper-ai-bridge build` bauen und nur dort installieren. Keine produktive Welt oder Zugangsdaten verwenden.
2. Einen isolierten Testwelt-Namen und die dedizierte Test-Bot-UUID in `settlementBounds.world` und `claimProtection.bot-uuid` eintragen; `claimProtection.required` auf `true` setzen. Die optionale Abhängigkeitsreihenfolge lädt Lands und WorldGuard vor der Bridge. Nur die jeweiligen bereits aktivierten Plugins erhalten Provider-Registrierungen; Lands-Abfragen bleiben zusätzlich `unknown`, bis Lands seinen dokumentierten `onLoad`-Callback für vollständig geladene Daten ausgelöst hat.
3. In der Testwelt getrennt eine Lands-Wilderness, eine Lands-Area/Subarea und WorldGuard-Regionen mit unterschiedlichen Prioritäten/überlappenden Bereichen vorbereiten. Die UUID des Test-Bots als Akteur verwenden. Die `claims`-Antworten müssen die Lands-`BLOCK_PLACE`-Berechtigung (Area bzw. Wilderness) und WorldGuards effektive `testBuild`-Abfrage abbilden; die Regionüberlappung wird durch WorldGuard selbst ausgewertet, nicht durch eigene Prioritätslogik der Bridge. Ein nicht konfigurierter Lands-Claim-World, ungeladene/fehlende WorldGuard-Regiondaten, fehlende Lands-Spielerdaten und Providerfehler müssen `unknown` liefern. Lands-Abfragen warten auf den dokumentierten `onLoad`-Callback.
4. Mit erlaubten und verweigerten Berechtigungen beide Provider einzeln und zusammen prüfen. Bei Überlappungen muss eine WorldGuard-Ablehnung sowie jede fehlende Systemabdeckung eine Freigabe verhindern. Die Bridge prüft die Claim-Ergebnisse nach dem ersten bounded Durchlauf in einem einzelnen Main-Thread-Tick erneut; Abweichungen verwerfen den Snapshot mit `CLAIMS_UNKNOWN`. Überschreitet die Zahl der Spalten das bestehende `maxChunksPerTick * 256`-Budget, muss die Anfrage mit `LIMIT` stoppen. Vor und nach Neustart dieselben Abfragen wiederholen; eine fehlende/deaktivierte Provider-Registrierung muss `unknown` ergeben. Die Bridge selbst darf bei diesen Tests keine Welt-, Entity-, Inventar- oder Claimdaten ändern.

Dieser Laufzeittest wurde in der Coding-Umgebung nicht ausgeführt. Die Versionszeilen belegen die installierten Pluginversionen, aber nicht die Kompatibilität der konkreten Paper-/WorldEdit-/Lands-Builds; der isolierte Test bleibt daher ein zwingendes Integrations- und Produktivfreigabe-Gate. WorldGuard-Prüfungen berücksichtigen Regionszugehörigkeit, Priorität und Vererbung über `RegionQuery.testBuild`; WorldGuard-Bypass-Berechtigungen werden nicht geprüft und dürfen dem Bot nicht erteilt werden. Ein nicht verfügbarer Lands-`LandPlayer` im Wilderness-Fall oder ein nicht verfügbarer WorldGuard-`RegionManager` ergibt `unknown`.

`job.operations` ist vollständig expandiert, lückenlos und eindeutig nach `sequence` ab 0 sortiert; jede Platzierung bindet einen face-adjacent Support sowie Vorher-/Nachher-Blockstate. Der Weltname und inklusive Bounds stammen aus dem Snapshot. `planHash` ist SHA-256 der UTF-8-JSON-Repräsentation des Jobs ohne `planHash` und `approvalExpiresAt`, kanonisiert nach RFC 8785; `templateHash` folgt dem oben definierten Domain- und Längenpräfix-Vertrag für die beiden unveränderten Katalogdateien. `passed=true` nur bei leerer `issues`-Liste und nach erfolgreichem vollständigem Preflight; Report, Job, Snapshot und Claim-Revision müssen exakt übereinstimmen. `materials` enthält Gesamtbedarf inkl. Weg, Fundament und Gerüst; fehlendes Material ergibt einen Fehler. Ein fehlgeschlagener Kandidat darf null Operationen enthalten, ist aber niemals ausführbar oder freigegeben. Ein Repair ist ein neuer Job mit derselben `projectId` und erhöhter `repairIteration`, nicht eine direkte Ausführung des Vision-Texts. Eingaben sind auf 2 MiB Template-Bytes und 65.536 Operationen beschränkt; der A*-Suchlauf stoppt fail-closed nach 8.192 erweiterten Knoten. Maximalgrößen sind zusätzlich serverseitig vor JSON-Parsing durchzusetzen.

## SQLite v1 (Entwurfschema)

Pro Verbindung `PRAGMA foreign_keys=ON`; WAL, `busy_timeout`, Backup und Verschlüsselung/Dateirechte je Betriebsumgebung. Transaktionen schützen Job- und Checkpoint-Änderungen. JSON-Spalten werden mit obigem Schema validiert, nicht allein durch SQLite.

```sql
CREATE TABLE projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE jobs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), state TEXT NOT NULL,
  plan_json TEXT NOT NULL, plan_hash TEXT NOT NULL, repair_iteration INTEGER NOT NULL CHECK(repair_iteration BETWEEN 0 AND 2),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE job_operations (job_id TEXT NOT NULL REFERENCES jobs(id), sequence INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','confirmed','conflict')), confirmed_at TEXT,
  PRIMARY KEY(job_id, sequence));
CREATE TABLE reports (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), kind TEXT NOT NULL CHECK(kind IN ('linter','vision')),
  report_json TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE player_suggestions (id TEXT PRIMARY KEY, player_uuid TEXT NOT NULL, text TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','considered','rejected')), created_at TEXT NOT NULL);
CREATE TABLE conversation_memory (id TEXT PRIMARY KEY, player_uuid TEXT NOT NULL, summary TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE chronicle (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), summary TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE llm_usage (id TEXT PRIMARY KEY, utc_day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  reserved_microusd INTEGER NOT NULL, actual_microusd INTEGER, reserved_tokens INTEGER NOT NULL, actual_tokens INTEGER, state TEXT NOT NULL);
CREATE TABLE executor_fence (id INTEGER PRIMARY KEY CHECK(id=1), token INTEGER NOT NULL);
```

### SQLite v2: Chatgedächtnis und LLM-Kosten (implementiert)

Die Chat-/Budget-Tabellen wurden als SQLite-Schema v2 eingeführt. Die aktuelle Bot-Datenbank setzt `PRAGMA user_version=3`, aktiviert Foreign Keys, WAL und `busy_timeout=5000`; Datenbank und dediziertes Datenverzeichnis erhalten restriktive Dateirechte. Bei einem vorhandenen Datenbankstand aus dem v1-Entwurf werden `conversation_memory` nach `player_memories`, `llm_usage` nach `llm_usage_ledger` und fehlende Spielernamen-/Preistabellenspalten additiv migriert. Neuere unbekannte `user_version`-Werte werden abgelehnt.

```sql
CREATE TABLE player_memories (
  player_uuid TEXT PRIMARY KEY, player_name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
  recent_interactions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(recent_interactions_json)),
  updated_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE player_suggestions (
  id TEXT PRIMARY KEY, player_uuid TEXT NOT NULL, player_name TEXT NOT NULL,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 1000),
  status TEXT NOT NULL CHECK(status IN ('pending','considered','rejected')), created_at TEXT NOT NULL
);
CREATE TABLE llm_usage_ledger (
  id TEXT PRIMARY KEY, utc_day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  price_table_version TEXT NOT NULL, reserved_microusd INTEGER NOT NULL CHECK(reserved_microusd >= 0),
  actual_microusd INTEGER, reserved_tokens INTEGER NOT NULL, actual_tokens INTEGER,
  state TEXT NOT NULL CHECK(state IN ('reserved','settled','unknown'))
);
```

`recent_interactions_json` enthält höchstens acht `{role,text,at}`-Einträge; Texte sind auf 500 Zeichen begrenzt und laufen nach 30 Tagen ab. Der Kontext eines LLM-Aufrufs enthält nur die letzten vier Interaktionen desselben Spieler-UUIDs. `deletePlayerData(playerUuid)` entfernt Gesprächsgedächtnis und Vorschläge dieses Spielers. Vorschläge sind ausschließlich unverbindliche Planner-Eingaben und werden nicht ausgeführt. Namen/UUIDs und private Unterhaltung werden nicht nach Redis oder in den öffentlichen Status gespiegelt.

Jede Anfrage reserviert innerhalb einer `BEGIN IMMEDIATE`-Transaktion Worst-Case-Kosten und Token vor dem Provider-Aufruf. Die UTC-Tagesbudgets summieren settled actuals sowie offene/unklare Reservierungen. `price_table_version` und positive Input-/Outputpreise je Million Tokens müssen Betreiber-seitig explizit konfiguriert und geprüft sein. Fehlen Usage-Metadaten oder ist das Provider-Ergebnis unklar, bleibt die Reservierung mit Status `unknown` konservativ im Budget; sie wird nicht stillschweigend freigegeben.

Jobs durchlaufen `draft -> validated -> executing -> completed` bzw. `paused`/`failed`; Zustandswechsel und bestätigt beobachtete Operationen transaktional sichern. Nur ein Executor mit gültigem Lease/Fencing darf fortfahren; nach Verlust sofort stoppen. Remote-Welt und SQLite bilden keine atomare Transaktion: beim Neustart zuerst Soll-/Ist-/Vorzustand vergleichen, Konflikte pausieren. Verbrauchte Sequenznummern nie blind wiederholen. Chronik und Chat-Erinnerungen erhalten Lösch-/Aufbewahrungsregeln, keine rohen privaten Unterhaltungen im öffentlichen Feed.

## Chat-Runtime-Credentials v1

Gemini verwendet `GEMINI_API_KEY_FREE` für alle Routineaufträge und `GEMINI_API_KEY` nur für freigegebene
Meilensteine. Alternativ die jeweiligen `*_FILE`-Varianten verwenden, niemals gleichzeitig. Der alte
Alias `GEMINI_FREE_API_KEY_FILE` ist nur ohne `GEMINI_API_KEY_FREE_FILE` gültig. Dateien müssen regulär,
lesbar, nicht leer und höchstens 4096 Bytes groß sein. Compose mountet zwei unterschiedliche Dateien
unter `/run/secrets/gemini_api_key_free` und `/run/secrets/gemini_api_key`. Die Schlüssel gehören nicht
in eine Environment-Datei oder den Container-Environment-Wert. SQLite bleibt auf Version 3.

## Website-Feed

Beispiel: `{"schemaVersion":1,"updatedAt":"2026-01-01T12:00:00Z","state":"building","project":"Markthalle","progressPercent":42,"chronicle":[{"at":"2026-01-01T11:00:00Z","summary":"Der Marktplatz wächst."}]}`. Publisher schreibt atomar das komplette validierte JSON mit TTL. Website-Adapter erhält per Redis-ACL ausschließlich Leserecht auf `festas:ai:public_status`, validiert Schema und Alter und zeigt nach Ablauf „offline/Status veraltet“. Alternativer Datei-Export: temporäre Datei und atomisches Rename, gleiche Validierung/Altersprüfung. Kein Spielername, Chat, Weltkoordinate, Claim, Secret, Inventar oder interne Fehlermeldung im Feed; Texte begrenzen und auf der Website als Text escapen.
