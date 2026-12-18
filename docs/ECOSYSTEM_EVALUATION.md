# Ökosystem-Bewertung: Was wir übernehmen, was nicht, und was als Nächstes kommt

Stand: Ergebnis der Prüfung von azalea, prismarine-viewer, minecraft-agentic, gdpc, prismarine-schematic,
BlueMap und BlueMapAPI sowie einer eigenen Recherche. Jede Entscheidung nennt ihren Beleg. „Umgesetzt“ heißt:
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
2. **GDMC-Rubrik in den Kritik-Prompts** (Idee aus gdpc): vier Kriterien (Anpassung, Funktionalität,
   erzählerische Wirkung, Ästhetik) als billige Textprüfung für den kostenlosen Schlüssel.
3. **BlueMap-Bilder als Kritik-Eingabe:** Der Workflow `BlueMap screenshots` im Server-Repo erzeugt die
   Ansichten bereits für Menschen. Eine Anbindung an die Bildjury des Bots (Abholen des Artefakts, Vorschau pro
   Bau) fehlt noch.
4. **`.litematic`-Import:** Format ist verbreiteter als `.schem` für Community-Bauten; würde den Codec ergänzen.
5. **Retrieval über Bau-Einbettungen:** Ähnliche gelungene Bauten finden statt nur Tags zu vergleichen.
6. **Headless-Renderer im Bot:** Eigene Isometrie aus Voxeln, unabhängig von BlueMap. Der vorhandene
   PNG-Renderer in `packages/verifier` ist der Ausgangspunkt.
7. **Schwarm:** Mehrere Helferbots (azalea-Ansatz, aber auch mit Mineflayer machbar), sobald die Bridge die
   Rate hergibt. Heute begrenzt der gemeinsame Takt (90 RPC/min), nicht die Zahl der Bots.
8. **Implizites Gemini-Caching:** Präfix-stabile Prompts sind bereits Teil des Routers; eine Messung der
   tatsächlichen Cache-Treffer wäre der nächste Schritt, bevor Modelle gewechselt werden. Es wurden **keine**
   Modell-Einstellungen auf schwacher Evidenz geändert.

## Live-Nachweis und offene Punkte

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
