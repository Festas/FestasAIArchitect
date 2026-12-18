# Ökosystem-Bewertung: Was wir übernehmen, was nicht, und was als Nächstes kommt

Stand: Ergebnis der Prüfung von azalea, prismarine-viewer, minecraft-agentic, gdpc, prismarine-schematic,
BlueMap und BlueMapAPI sowie einer eigenen Recherche; die zweite Runde (craftmatic, voxwright, hueblocks,
BlockPrint, MGAIA, BMTrails, LandsAPI, deepslate) steht ab „Zweite Runde“. Jede Entscheidung nennt ihren Beleg. „Umgesetzt“ heißt:
im Code, mit Test; „Roadmap“ heißt ausdrücklich **nicht** gebaut.

## Entscheidungen im Überblick

| Projekt | Entscheidung | Warum |
| --- | --- | --- |
| [azalea](https://github.com/azalea-rs/azalea) (Rust) | **Nicht übernehmen** | Nur die jeweils neueste Minecraft-Version, Mehrversionsbetrieb ist laut Projekt ein Nicht-Ziel. Wir verbinden Mineflayer 1.21.4 hinter Velocity/ViaVersion zu Paper 26.2. Ein Wechsel würde Bot, Pfadsuche und Tests neu schreiben, ohne dass ein Bauvorgang schneller wird: Der Engpass sind Bridge-Takt und Modellquote, nicht der Client. Idee für später: mehrere leichte Helferbots (Schwarm), falls die Bridge-Rate es erlaubt. |
| [prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer) | **Nicht übernehmen** | Unterstützt bis 1.21.4, Headless-Betrieb braucht native `gl`-Pakete und eine Software-Rendering-Kette, und BlueMap liefert den 3D-Betrachter bereits öffentlich. Stattdessen: Screenshots der echten BlueMap (siehe unten). |
| [minecraft-agentic](https://github.com/NoblerWorks-HQ/minecraft-agentic) (MIT) | **Ideen übernehmen, Code nicht** | Dessen Kritiker kombiniert eine ASCII-Schichtenansicht des Blueprints mit Mehrwinkel-Screenshots und liefert einen kleinen Korrekturpatch (< 120 Blöcke). Das ist ein Entwurf (Roadmap dort), kein fertiger Code. Wir haben bereits Bildjury, Voxel-Prüfung und 3D-Wegsuche. Der Patch-Gedanke ist unten als Roadmap erfasst. |
| [gdpc](https://github.com/avdstaaij/gdpc) | **Rubrik des Wettbewerbs übernehmen (Roadmap), Code nicht** | gdpc ist das Werkzeug des GDMC-Wettbewerbs (Generative Design in Minecraft). Dessen Bewertungskriterien (aus unserer Webrecherche, nicht aus dem gdpc-Code): Anpassung an das Gelände, Funktionalität, erzählerische Wirkung und Ästhetik sind eine billige, textbasierte Ergänzung der Kritik-Prompts. Geometrie-, Buch- und Pufferhilfen gibt es bei uns schon (Voxel Forge, `build.apply` v2/v3). |
| [prismarine-schematic](https://github.com/PrismarineJS/prismarine-schematic) | **Als Referenz nutzen, eigenen Codec bauen** | Das npm-Release 1.3.0 kann keine Sponge-v3-Dateien lesen (nur der Git-Stand). Wir brauchen zudem harte Grenzen und unsere Blockzustandsprüfung. Umgesetzt als `packages/voxel-forge/src/sponge.ts`, gegen die Upstream-Bibliothek gegengeprüft. |
| [BlueMap](https://github.com/BlueMap-Minecraft/BlueMap) 5.23 und [BlueMapAPI](https://github.com/BlueMap-Minecraft/BlueMapAPI) | **Umgesetzt** | Die API (im Plugin als 2.8.0 gebündelt) erlaubt Marker-Sets zur Laufzeit. Daraus wird der „Atlas“: das Weltgedächtnis des Architekten auf der Live-Karte. |

## Umgesetzt

### 1. BlueMap-Atlas (Bot → Redis → Paper-Plugin → BlueMap)

Der Bot zeichnet sein Wissen auf die öffentliche Karte `https://survival.festas-builds.com`:

| Set (`festas-atlas-…`) | Inhalt | Standard |
| --- | --- | --- |
| `regions` | Zivilisationen als flache Umrisse (vereinfachte konvexe Hülle der Bauten) plus Mittelpunkt mit Kultur, Epoche, Fraktionen | sichtbar |
| `constructs` | Jeder Bau als Quader über seinem Grundriss (Straßen und Brücken als Linie); Popup mit Art, Status, Bewertung, Datum, Blockzahl, Höhe, Verfahren; Ruinen grau, Teilbauten rot | sichtbar |
| `routes` | Handel, Bündnis, Rivalität und Geschichte zwischen Zivilisationen als Bogenlinien | sichtbar |
| `chronicle` | Die letzten zehn Chronikeinträge und Ruinen-Marker | sichtbar |
| `quality` | Kritikwerte als Wärmekarte | **versteckt** |

- **Vertrag:** `atlas.publish` in `packages/shared/src/atlas-bridge.ts` (Zod, streng). Details in
  [`DATA_CONTRACTS.md`](DATA_CONTRACTS.md). Transport ist derselbe Redis-Stream wie alle Bridge-Aufrufe;
  es gibt **keinen neuen Port, kein neues Geheimnis, keinen HTTP-Server**.
- **Ableitung:** `packages/world-brain/src/atlas.ts` (`buildAtlas`) ist rein und deterministisch; die
  Revision ist ein sha256 über den Inhalt, Unverändertes wird nicht erneut gesendet. Grundrisse kommen aus
  den exakten Masken des Archivs (`footprint.ts`: konvexe Hülle, Visvalingam-Vereinfachung, Mittellinie).
- **Takt:** höchstens alle 10 Minuten und nur bei neuer Revision. Rückzug nach 5 Minuten (Bridge fehlt oder
  älter), 10 Minuten (abgelehnt) bzw. 30 Minuten (Atlas abgeschaltet). Der Atlas-Schritt ist vor der Bauarbeit
  und blockiert sie nie.
- **Paper:** `AtlasService` validiert doppelt (Zod-Spiegel in Java), speichert atomar
  `plugins/FestasAIBridge/atlas.json` und schreibt die Sets über `BlueMapAPI.onEnable` in alle Karten der Welt.
  BlueMap-Marker leben nur im Speicher, daher wird bei jedem Start und `/bluemap reload` neu angewandt. Nur
  `festas-atlas-*`-Sets werden ersetzt. BlueMap bleibt optional (`required: false`).
- **Sicherheit:** Alle Texte aus dem Modell sind Klartext (keine `<>&"`), Java escaped Popups erneut. Atlas-Aufrufe
  nutzen die vorhandene Rate-Begrenzung (90/min) und ändern keinen Block.
- **Beobachtbar:** Bot-Logs `Architect atlas published N M active|absent`, `… rejected (CODE)`, `… unavailable`;
  `chat-pilot` zählt sie (`architect_atlas_*`), die Server-Diagnose zeigt `bridge_atlas` und `atlas_bluemap`.

### 2. Architekten-Karte „Architekt (mit Untergrund)“

Die Karte `world` blendet beleuchtete Höhlen unter Y 55 aus. Minen, Katakomben und Kavernenstädte des
Architekten wären dort unsichtbar. `survival/plugins/BlueMap/maps/architect.conf` im Server-Repo rendert deshalb
die Hauptwelt ein zweites Mal ohne Höhlenausblendung, begrenzt auf einen 3000×3000-Kasten um die Siedlung
(`render-mask`), damit Renderzeit und Speicher beschränkt bleiben.

### 3. Sponge-Schematic-Import und -Export (`.schem` v1–v3)

- **Codec:** `packages/voxel-forge/src/sponge.ts`. Eigener NBT-Leser/-Schreiber ohne Abhängigkeit, gehärtet
  (Tiefe ≤ 32, Längenprüfung gegen Restbytes, gzip-Ausgabe ≤ 16 MiB, komprimiert ≤ 256 KiB, Volumen ≤ 4.194.304,
  Palette ≤ 4096, Blöcke ≤ 262.144). Liest v1/v2/v3, schreibt v3 (DataVersion 4189).
- **Übersetzung:** Zustände werden mit `validateState` normalisiert und gegen die Survival-Palette gefiltert;
  Rotation 0–3 dreht `facing`, `axis`, `rotation`, Seiten- und Schienenzustände. `waterlogged` wird entfernt.
  Verworfene Blöcke werden **je Material gemeldet** (`skippedSummary`), nichts verschwindet still.
- **Gegenprüfung:** gegen den Upstream-Stand von prismarine-schematic mit echten WorldEdit-Dateien.
  `smallhouse1.schem` (v2): 3141 übernommen + 60 verworfen = 3201 Nicht-Luft-Blöcke, 0 Abweichungen.
  `worldedit-v3.schem` (v3): 960 + 56 = 1016, 0 Abweichungen. Von uns geschriebene v3-Dateien (Haus, Kirche,
  Schiff) liest deren Leser ohne fehlerhaften Block.
- **Bibliothek:** `packages/bot-client/src/schematic-library.ts`. Verzeichnis `schematics/` neben der SQLite-Datei
  des Bots (kein Env). Höchstens 64 Dateien, Neuabgleich alle 5 Minuten, Symlinks werden ignoriert, es zählen nur
  Dateien, die auf eine Parzelle passen (x, z ≤ 20, y ≤ 96). Der Architekt kann einen Bau mit `kind: schematic`
  wählen; die Datei steckt als Base64 im Rezept, ein Replay hängt also nicht vom Verzeichnis ab.
- **CLI:** `npm run schematic -- inspect <datei>` und `npm run schematic -- export <archetyp> <ziel>`.
- **Ehrlich:** Die Bibliothek wird **leer ausgeliefert**. Der Architekt bietet die Art erst an, wenn Dateien
  vorhanden sind. Nichts wurde heruntergeladen oder importiert.

## Eigene Recherche: Was uns weiterbringen kann (Roadmap, nicht umgesetzt)

Reihenfolge nach Nutzen pro Aufwand:

1. **Korrekturpatch statt Neubau** (Idee aus minecraft-agentic): Kritik liefert eine ASCII-Schichtenansicht
   des Ist-Zustands plus Mehrwinkel-Bilder und erhält als Antwort einen Patch (Blöcke hinzufügen/entfernen, < 120).
   Spart Abriss und Token. Voraussetzung: Screenshots der Karte oder des Renderers als Eingabe der Bildjury.
2. ~~**GDMC-Rubrik in den Kritik-Prompts**~~ umgesetzt (feste Rubrik mit Fehlerliste), siehe „Zweite Runde“.
3. **BlueMap-Bilder als Kritik-Eingabe:** Der Workflow `BlueMap screenshots` im Server-Repo erzeugt die
   Ansichten bereits für Menschen. Eine Anbindung an die Bildjury des Bots (Abholen des Artefakts, Vorschau pro
   Bau) fehlt noch.
4. ~~**`.litematic`-Import**~~ umgesetzt, siehe „Zweite Runde“.
5. **Retrieval über Bau-Einbettungen:** Ähnliche gelungene Bauten finden statt nur Tags zu vergleichen.
6. **Headless-Renderer im Bot:** Eigene Isometrie aus Voxeln, unabhängig von BlueMap. Der vorhandene
   PNG-Renderer in `packages/verifier` ist der Ausgangspunkt.
7. **Schwarm:** Mehrere Helferbots (azalea-Ansatz, aber auch mit Mineflayer machbar), sobald die Bridge die
   Rate hergibt. Heute begrenzt der gemeinsame Takt (90 RPC/min), nicht die Zahl der Bots.
8. **Implizites Gemini-Caching:** Präfix-stabile Prompts sind bereits Teil des Routers; eine Messung der
   tatsächlichen Cache-Treffer wäre der nächste Schritt, bevor Modelle gewechselt werden. Es wurden **keine**
   Modell-Einstellungen auf schwacher Evidenz geändert.

## Zweite Runde: acht weitere Repositories

Geprüft wurden README, Lizenz und der tragende Code. **Lizenzregel:** Aus Projekten ohne Lizenz oder mit AGPL
(voxwright) wurde nichts kopiert, nur die Idee übernommen; alles Umgesetzte ist eigener Code. Die MIT-Projekte
(craftmatic, MGAIA, BMTrails, deepslate) dienten als Referenz. craftmatic-Funktionen wurden ausschließlich in einem
wegwerfbaren Prüfskript außerhalb des Repos zur Gegenprüfung benutzt.

| Projekt (Lizenz) | Entscheidung | Warum |
| --- | --- | --- |
| [craftmatic](https://github.com/tribixbite/craftmatic) (MIT) | **Zwei Ideen umgesetzt** | (1) Deterministische Bewertung per binärer Fehlerliste statt freier Note, weil das die Streuung des Bildmodells senkt (`defect-score.ts`). (2) `.litematic` lesen und schreiben. Nicht übernommen: GLB-Voxelisierer, texturierter Renderer und Google-Tiles (kein Nutzen für einen Bot, der aus Voxeln baut und BlueMap bereits hat). Neue Raumtypen (Observatorium, Tresor, Galerie, Gewächshaus, Schmiede) bleiben Roadmap: `interior.ts`, `ROOMS` und die Block-Allowlist bräuchten dafür Erweiterungen. |
| [voxwright](https://github.com/lzif/voxwright) (AGPL-3.0) | **Nur Ideen** | Registerprüfung mit „meintest du …“-Fehlern wurde als eigene Reparaturhinweise umgesetzt (`suggest.ts`). Die Exportformate `.nbt` und `.mcstructure` sind Roadmap. Seine echten `.litematic`-Dateien dienten **lokal** zur Gegenprüfung und sind nicht im Repo. |
| [hueblocks](https://github.com/1280px/hueblocks) (keine Lizenz) | **Nur Idee** | OkLab als Farbraum, um Paletten zu beurteilen. Umgesetzt als deterministischer Palettenbericht (`packages/verifier/src/palette.ts`). |
| [Minecraft-Building-App / BlockPrint](https://github.com/Bearcraft02/Minecraft-Building-App) (keine Lizenz) | **Nur Idee** | Materialliste mit Stack-Rechnung, jetzt im Popup jedes Baus. Schichtweise Anleitung entspricht bereits unseren Bauphasen. Eine Quellen-/Credit-Datei je Bibliotheksbau bleibt Roadmap. |
| [MGAIA-Minecraft-GDMC](https://github.com/ScholliYT/MGAIA-Minecraft-GDMC) (MIT) | **Eine Idee umgesetzt** | Seine „Wassersimulation“ ist eigentlich ein iteratives Glätten von Wegen mit Anziehung zwischen Wegen und Abstoßung durch Hänge und Häuser. Übernommen wurde der Kern: Straßen sollen Gelände „spüren“. Handelsstraßen zwischen Siedlungen nutzen nun Dijkstra mit Geländekosten statt Breitensuche. Nicht übernommen: Wave-Function-Collapse-Gebäude (Python-Pickles, kein Formatvorteil für uns), LLM-Erzähler (wir haben Lore und Chronik). |
| [BMTrails](https://github.com/Mark-225/BMTrails) (MIT) | **Angepasst, nur für den Bot** | Spuren als BlueMap-Linien. Wir zeichnen ausschließlich den Weg des Architekten-Kontos, **nie** echte Spieler (Datenschutz). |
| [LandsAPI](https://github.com/IncrediblePlugins/LandsAPI) | **Nichts zu tun** | Unser `LandsClaimProtectionAdapter` nutzt bereits `LandsIntegration`, `LandWorld.getArea(x,y,z)` und die Wildnis-Rollenprüfung; das veraltete `getArea(Location)` verwenden wir nicht. Compile-Abhängigkeit 8.0.0, Server Lands 8.1.0. Optional und gering im Nutzen: `getAreaByUnloaded`. |
| [deepslate](https://github.com/misode/deepslate) (MIT) | **Roadmap, nicht jetzt** | Kann Weltgenerierung nachrechnen (NoiseRouter), der Seed steht im Server-Repo (`survival/server.properties`). Gründe dagegen: Versionsdrift (Paper 26.2 gegen deepslate 0.27.3), es braucht Datapack-JSON, wir können es hier nicht gegen die echte Welt prüfen, und echte Vermessungen brauchen wir ohnehin. Nutzen für später: unbegangenes Gelände vorab einschätzen. |

### Umgesetzt (Runde 2)

1. **Feste Rubrik statt freier Note** (`packages/bot-client/src/critique.ts`). Kategorien Silhouette, Detail,
   Funktion, Geschichte (und Gelände bei Standortbildern) plus Fehlerliste (flache Wände, bündiges Dach, eintönige
   Palette, schwebende Teile, kein Eingang, Geländekonflikt, unbeleuchtet, falsche Proportionen). Die Note
   berechnet der Code aus Gewichten und Abzügen; dasselbe Urteil ergibt immer dieselbe Note, unabhängig von der
   Stimmung des Modells. Die Prompts von Design-Studio (Vorschau, `reviewBuilt`, Meilenstein) und Weltdirektor
   (`critique`, `refine`) nutzen die Rubrik, das alte `{"score":n}` wird weiter gelesen. Die Fixtexte der Fehler
   fließen als konkrete Änderungswünsche in die nächste Revision.
2. **Gemessene Palette schlägt Behauptung** (`packages/verifier/src/palette.ts`). Materialfamilien (Treppen, Stufen,
   Zäune … zählen zu ihrem Grundmaterial), OkLab-Kontrast (P90−P10 der Helligkeit), Farbfamilien und die Flags
   `monotone`, `low-contrast`, `busy` (erst ab 150 gezählten Blöcken; Gelände, Laub, Wasser und Pflanzen zählen
   nicht). Ein gemessener monotoner Bau bekommt den Fehler `monotone_palette`, auch wenn das Modell ihn nicht sah;
   eine gemessen gute Palette entfernt einen behaupteten.
3. **Reparaturhinweise statt „ungültig“** (`packages/city-planner/src/suggest.ts`). Ein verworfener Motivblock meldet
   den Grund und die Korrektur („`oak_plank` ist kein erlaubter Block, meintest du `oak_planks`?“, „kein solches
   Palettentoken, meintest du `$frame_stairs`?“, ungültige Eigenschaften, auch bei gültigem Token). Der Abstand ist Damerau-Levenshtein mit
   Obergrenze, Gleichstand entscheidet alphabetisch. Das Studio gibt bis zu drei Hinweise an die Revision weiter.
4. **Handelsstraßen mit Geländekosten** (`tradeCorridor` in `packages/city-planner/src/town.ts`, Aufruf in
   `settlement-loop.ts`). Dijkstra mit festem Gleichstandsverhalten. Zusatzkosten je 20×20-Zelle aus der Vermessung:
   Wasser > 100 Spalten +6, > 20 +2; Schlucht > 30 +8, sonst +2; Hang bis +4; Höhlen +2; Hindernisse +1; nie
   vermessen +0,5. Ohne Vermessung ist das Ergebnis **identisch** zur alten Breitensuche. Folge: eine Straße
   umgeht einen See, wenn der Umweg billiger ist als die Brücke, und bricht nicht in endlose Umwege aus.
5. **`.litematic`** (`packages/voxel-forge/src/{litematic,nbt,sponge}.ts`). Ein gemeinsamer Rohschematic-Typ
   (Palette plus Zellenstrom) lässt Sponge und Litematica dieselbe Normalisierung, Rotation und dieselben Grenzen
   nutzen. Gelesen werden Litematica v5–v7 mit **allen Regionen** (Versätze, negative Größen, Überlappung),
   geschrieben wird eine einregionige v6-Datei. Bibliothek und CLI nehmen beide Endungen. Dateien aus neueren
   Minecraft-Versionen verlieren unbekannte Blöcke **gemeldet**, nicht still.
6. **Baustoffliste im Popup** (`footprint.ts`, `archive.ts`, `atlas.ts`): „440 Oak Planks (6 St. + 56)“,
   höchstens sechs Materialien. Alt-Caches werden beim nächsten Lesen einmal ergänzt und überstehen eine
   unlesbare Maske.
7. **Spur des Architekten** (Java: `TrailTracker`, `TrailDocument`, `BlueMapAtlasView`, `AtlasService`, FestasAIBridge
   0.5.0). Eigenes BlueMap-Set `festas-trail`, Schalter `atlas.trail`. Datenschutz durch Konstruktion: nur das
   konfigurierte Architekten-Konto wird gelesen, nur seine Position, nur im Speicher, ohne Namen oder UUID im
   Dokument. Details und Grenzen in [`DATA_CONTRACTS.md`](DATA_CONTRACTS.md).

### Nachweis dieser Runde

- **`.litematic` gegen unabhängige Leser geprüft** (prismarine-nbt und die reinen Bit-Packer von craftmatic, außerhalb
  des Repos): `Rafeals_house.litematic` (Litematica v7, Datenversion 5023) 762 Nicht-Luft-Blöcke = 725 übernommen +
  37 verworfen, **725 von 725 Positionen** stimmen; `basic.litematic` (v6) 37 von 37. Die 37 verworfenen Blöcke sind
  Kisten, Fässer, Eisentüren, Öfen und Blöcke neuerer Versionen; sie stehen im Bericht. Von uns geschriebene Dateien
  (Haus 1614, Kirche 12.622, Schiff 1370, Kaverne 2692 Blöcke) lesen die unabhängigen Leser mit 0 Abweichungen. Die
  Palettenbreiten bis 300 (inklusive Werten über zwei 64-Bit-Wörter) prüft ein Test mit einem eigenen, bitweisen
  Schreiber.
- **Tests, die den Fehler wirklich fangen:** Absichtlich eingebaute Fehler in der Zwei-Wort-Grenze des Entpackers und des
  Packers lassen die Tests fehlschlagen (Mutationsprobe). Prüffälle: alle Palettenbreiten bis 300, Region mit negativer
  Größe, Überlappung, beschädigte und feindliche Dateien.
- Java (`AtlasTest`, lokal gegen die echten BlueMap-Klassen 5.23): Tracker (Schrittweite, Sprung, Weltwechsel,
  Ringspeicher), Dokument gegen den Atlas-Vertrag, Darstellung auf allen Karten, Wiederherstellung nach Reload, und
  dass ein neuer Atlas die Spur nicht entfernt. Der Paper-spezifische Teil (Scheduler, Spielersuche) lässt sich
  lokal nicht kompilieren, weil `repo.papermc.io` hier nicht erreichbar ist; er wird vom gehosteten Gradle-Build
  geprüft.

### Ehrliche Grenzen

- Dass die feste Rubrik die Streuung des Bildmodells **in der Praxis** senkt, ist belegt für die Berechnung (gleiche
  Eingabe, gleiche Note), nicht gemessen für die Urteile des Modells. Das zeigen erst Produktionsdaten.
- Die Geländekosten sind Schätzwerte aus der Vermessung, nicht kalibriert; Tests belegen die Richtung (Umweg um
  einen See, kein absurder Umweg), nicht die beste Gewichtung.
- Litematica-Dateien mit Block-Entities (Kisten, Schilder-Text), Entitäten oder Ticks verlieren diese bewusst.
- Die Spur ist ein Anzeigehilfsmittel: Sie speichert nichts, überlebt keinen Neustart und zeigt nur die letzten ~256
  Messpunkte (alle 5 Sekunden).
- Ein echter Bau aus einer `.litematic`-Datei auf dem Server steht aus, weil die Bibliothek leer ausgeliefert wird.

### Roadmap aus Runde 2 (nicht gebaut)

1. **Geländevorschau mit deepslate** (siehe Tabelle) für unbegangenes Gelände.
2. **Neue Raumtypen** (Observatorium, Tresor, Galerie, Gewächshaus, Schmiede) in `interior.ts`, `ROOMS` und der
   Allowlist.
3. **Export `.nbt` und `.mcstructure`** neben `.schem` und `.litematic`.
4. **Quellen-/Credit-Datei** je Bibliotheksbau (Autor, Lizenz) und Anzeige im Popup.
5. **Wegverschmelzung** (MGAIA-Idee): Straßen, die nahe beieinander verlaufen, zu einer gemeinsamen Achse relaxieren.
6. **`getAreaByUnloaded`** der Lands-API für Claim-Prüfungen in nicht geladenen Chunks (geringer Nutzen).

## Live-Nachweis Runde 2 (FestasAIBridge 0.5.0)

Ausgeliefert über den gehosteten Ablauf (Bot-Deploy, Config-Deploy, JAR mit angekündigtem Neustart). Der gehostete
Build kompiliert die Paper-Schicht der Bridge mit der echten Paper-API und führt `AtlasTest` aus (grün).

- Diagnose nach dem Neustart: `Enabling FestasAIBridge v0.5.0`, `bridge_atlas=true`, `bridge_trail=true`,
  `trail_sampler=on`, `atlas_bluemap=found`, `bot_in_survival=true`; Paper bei 19,97 TPS (`tps_100:1997`), MSPT 5,1 ms.
  `atlas.json` ist mit den Baustoff-Zeilen von 22.759 auf 42.856 Bytes gewachsen.
- Bot-Status: `architect_atlas_published=2`, `architect_atlas_bluemap_active=2`, `architect_atlas_unavailable=0`.
  **Eine** Ablehnung `architect_atlas_rejected_INTERNAL=1` trat im Zeitfenster des Neustarts auf; danach wurde ein Atlas
  mit den neuen Popups angenommen, der Zähler blieb bei 1. Die Ursache ist **nicht bewiesen**. Gegenprobe: Der echte
  Java-Validator akzeptiert lokal einen realistischen Atlas mit den neuen Zeilen (40 Bauten, 81 Marker).
- BlueMap (Screenshots des Workflows, Artefakt): Das Set `festas-trail` mit einer Linie erscheint, sobald der
  Architekt sich bewegt hat; die gelbe Linie liegt neben dem Spielermarker des Architekten. Acht Minuten nach dem
  Neustart fehlte das Set noch, der Bot stand offenbar still (weniger als zwei Messpunkte). Das ist das vorgesehene
  Verhalten. Atlas-Sets (`regions` 4, `constructs` 36 bzw. 37, `chronicle` 1, `quality` 36 bzw. 37) und fremde Sets
  (`me.angeschossen.lands`, `CMIWarps`) blieben unberührt.

**Nicht live beobachtet:** Rubrik und Palettenbericht (laufen erst im nächsten Studio-Zyklus mit Bildjury),
Reparaturhinweise (nur bei einem fehlerhaften Motiv), Geländekosten (erst wenn eine Stadt den Radius 12 erreicht und
eine Schwestersiedlung gründet), `.litematic` (die Bibliothek ist leer) und das Aussehen der Baustoff-Zeile im Popup
(geprüft wurde nur die Menge der Marker). Für diese Teile gelten Unit-Tests, die Gegenprüfung der Dateien und der
gehostete Build, nicht ein Produktivlauf.

## Live-Nachweis und offene Punkte (Runde 1)

Geprüft am Produktivserver nach dem Neustart mit FestasAIBridge 0.4.0:

- Diagnose: `Enabling FestasAIBridge v0.4.0`, `atlas_bluemap=found`, `bridge_atlas=true`, `atlas.json` gespeichert
  (22.759 Bytes), Paper bei 20,00 TPS (`tps_100:2000`), MSPT 5,7 ms, `bot_in_survival=true`.
- Bot-Status: `architect_atlas_published=1`, `architect_atlas_bluemap_active=1`; `architect_atlas_unavailable=2`
  stammen aus der Zeit vor dem Neustart (ältere Bridge) und zeigen den vorgesehenen Rückzug.
- Screenshots des Workflows `BlueMap screenshots` (Artefakt, nicht im Repo): Auf `world` und `architect` stehen
  die Sets `festas-atlas-regions` (4), `-constructs` (18 bzw. 19 Quader), `-chronicle` (1) und das versteckte
  `-quality` (18 bzw. 19). Fremde Sets (`me.angeschossen.lands`, `CMIWarps`) blieben unberührt. Die Quader und
  der Zivilisationsumriss liegen sichtbar über dem gerenderten Gelände und den Gebäuden.
- Leere Sets entfallen: `festas-atlas-routes` fehlt, solange keine Beziehung zwischen Zivilisationen existiert.

Noch offen:

- Die Karte `architect` rendert mit einem Thread und war beim Test erst teilweise fertig (schwarze Flächen);
  der Untergrund-Nutzen ist erst danach beurteilbar. Der Atlas selbst liegt bereits darüber.
- Die Schematic-Bibliothek ist leer und wurde daher nie produktiv gewählt; die Pipeline ist durch Tests und die
  Gegenprüfung belegt, nicht durch einen echten Bau auf dem Server.
- Das Aussehen der Popups wurde nicht geprüft (nur die Marker und ihre Anzahl).
