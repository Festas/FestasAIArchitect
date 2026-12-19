# Gigabuilds: Meisterplan statt Kachelwerk

Stand: Paket `packages/masterplan` und Bot-Seite `packages/bot-client/src/giga/`. Der Schalter ist standardmäßig aus
(`ARCHITECT_GIGA`, siehe unten). „Getestet“ heißt: automatischer Test in diesem Repository. Was nur auf dem echten
Server prüfbar ist, steht unter „Ehrliche Grenzen“.

## Warum der Bot immer dasselbe gebaut hat

Die Ursachen sind im Code nachweisbar, nicht vermutet:

| Ursache | Fundstelle (vor diesem Umbau) |
| --- | --- |
| Die Stadt ist ein Raster aus Zellen von 20 × 20 Blöcken, Straßen laufen achsparallel. | `city-planner/src/town.ts`, `layoutTown` |
| Häuser kennen nur die Drehungen 0°, 90°, 180°, 270°; die Generatoren haben wenige feste Grundrisse. | `city-planner/src/generators/*` |
| Es gibt höchstens einen Bauauftrag gleichzeitig, jede Zelle wird einzeln gewürfelt. | `settlement-loop.ts` |
| Es gibt keinen Gesamtplan: Plätze, Wege und Gebäude entstehen nacheinander ohne Bezug. | – |

Das ist für eine Siedlung in Stückchen in Ordnung, aber es kann weder ein Tempelbezirk von über 500 × 500 Blöcken noch
eine Burgstadt mit Feldern ringsum entstehen. Ergebnis war genau das, was beobachtet wurde: gleiche Kacheln.

## Überblick

```text
 Platz suchen ─► vermessen ─► Konzepte ─► Revisionsrunden ─► Sichtprüfung ─► Anpassung ─► Bauen ─► Fernweg
 (ganze Karte,   (4 Runden)   (LLM/Regeln)  (3 bis 8, Kritiker)  (Bild, frei)   (Terraforming)  (Stamps 64×64)  (zum Nachbarn)
  Biom, Gelände)
```

Alles läuft als **neue Art von Landmark-Auftrag** (`kind: giga`) über dieselbe geschützte Bridge wie bisher. Es gibt
keinen neuen Port, keinen neuen Befehl und keine Kommandos auf dem Server.

### 1. Platz suchen und vermessen (`giga/seek.ts`, `giga/survey.ts`, `masterplan/macro.ts`; Rückfall: `giga/orchestrator.ts`, `giga/read.ts`)

**Standortwahl im Großen.** Mit Frontier und einer Bridge, die `world.*` kann (`docs/DATA_CONTRACTS.md`), würfelt der Bot
keinen Ort in der Nähe mehr aus. Er liest die ganze Karte vom Server, ohne hinzulaufen: die Liste der erzeugten Regionen
(512 × 512 Blöcke), je Region 16 × 16 Zellen zu 32 × 32 Blöcken (Höhe, Wasseranteil und -tiefe, Rauheit, Baumanteil,
Bebauung, Biom, Schutz) und auf Wunsch exakte Säulen. Er grenzt in vier Runden ein; jede Runde darf Kandidaten
verwerfen, und der Stand steht in `meta.macro`, sodass ein Neustart nichts verliert. Das Feld der besten Orte
(`SEEK_DEFAULTS`: 6 Kandidaten, 3 Finalisten, Scanradius 270, Mindestabstand 450, Reichweite 4500 Blöcke) wird gemerkt;
fällt ein Platz durch, rückt der nächste nach.

1. **Weltkarte lesen und ordnen.** Jede Region wird einmal geladen (6 je Schritt) und mit der Zeit ihrer Datei im
   Speicher abgelegt; unveränderte Regionen kommen bei der nächsten Suche von dort. `rankMacroSites` setzt eine Scheibe
   in Baugröße auf jede Zelle: hart verworfen werden unbekanntes Gelände (unter 92 % erzeugt), Sperrzonen samt Radius
   (Heimatsiedlung, andere Werke, Projekte, Fernwege), geschützte Zellen, mehr als 6 % Bebauung und mehr als 55 % Wasser;
   der Rest erhält Punkte für Ebenheit und sanftes Relief, Küste, Fluss und Hügel (Abwechslung) und Abzüge für Wald, Gipfel,
   Ufer, Tiefwasser, Entfernung und Unsicheres. Gibt es keinen brauchbaren Ort, lässt Chunky über `world.pregen` am Rand
   neues Gelände erzeugen (höchstens zwei Aufträge je Suche, bis zu 25 Minuten Wartezeit, Abfrage alle 75 s).
2. **Gelände ansehen.** Die besten sechs bekommen ein Geländeprofil (Säulen im Abstand 4 über den ganzen Scanradius) und
   werden um bis zu ±120 Blöcke verschoben: `scoreSite` bewertet Ebenheit, Wasser, Aussicht und Baugrund neu, und
   `rankArchetypes` sagt, welche Bauart dort passt (Burgstadt, Tempelbezirk, Hafen, Terrassenstadt …).
3. **Probeentwurf.** Die besten drei erhalten einen regelbasierten Entwurf samt Anpassung ans Gelände (`conceive`,
   `fitPlan`): Wie viel Erde wird je Säule bewegt, wie viele Gebäude fallen weg? Die Note ist das Mittel aus Platz- und
   Probewertung. So gewinnt nicht der flachste Ort, sondern der, für den ein Entwurf am besten passt.
4. **Feinvermessung.** Der Sieger wird in voller Auflösung gelesen (Scheiben zu 128 Blöcken). Bleiben mehr als 3 %
   unbekannt, erzeugt Chunky nach. Erst danach beginnt das Atelier (Abschnitt 2).

Der Stil folgt dem Biom des gewählten Platzes (Abschnitt 2). Ohne `world.*` (alte Bridge, Abfrage schlägt fehl) fällt der
Bot für 15 Minuten auf die Erkundung zu Fuß zurück:

* Gegründet wird erst nach mindestens sechs gewöhnlichen Bauten der Heimatsiedlung und einer Abkühlzeit von 3 Stunden
  (`GIGA_DEFAULTS`: `minWorks 6`, `cooldownMs`, Abstand 380–900 Blöcke, Scanradius 270).
* Der Bot wählt Kandidaten, die mindestens 420 Blöcke von Heimat, verworfenen Orten und früheren Projekten entfernt
  sind **und** mindestens Scanradius + 70 Blöcke von jeder Sperrzone (`giga/zones.ts`): Heimatzone, Umrisse anderer
  Werke außerhalb davon (+24), fertige oder begonnene Projekte (Radius + 60) und Fernwege (Korridor). Findet ein Ring
  keinen freien Platz, sucht er weiter draußen. Gerät ein laufendes Projekt in eine Sperrzone (etwa weil es vor dieser
  Regel gegründet wurde), bricht der Bot es ab, bevor er weiterbaut. Dann läuft er ein Sechseckgitter von Aussichtspunkten ab (relokalisiert bis 110 Blöcke weit über die Bridge, sonst zu
  Fuß). An jedem Punkt liest er Höhen, Wasseroberfläche, Biom und Felsigkeit (`scanColumn`, `scanArea`) in ein
  `Heightfield` (Boden, Wasser, Biom je Säule).
* Schon der erste Blick kann den Platz verwerfen (zu viel Wasser, zu steil ab 35 % Steilhang, zu wenig sichtbar), und nach
  fünf Aussichtspunkten fällt ein Zwischenurteil (`scoreSite` ohne Unbekanntes unter 0,2), damit ein Gebirge nicht den
  ganzen Ring kostet. Die Sprünge fragt der Bot als Leiter kürzerer Hops (110, 84, 60, 38 Blöcke) beim Server an; der
  Server verweigert Plätze in nicht mehr geladenen Chunks (`UNLOADED`), eine Absage kostet keine Wartezeit. Direkt nach
  einem Sprung sind die Chunks noch nicht da; überwiegen ungeladene Säulen, schaut der Bot bis zu viermal erneut hin.
  Nach sechs verworfenen Plätzen gibt er die Suche auf und versucht es nach 20 Minuten neu; verworfene Orte früherer
  Projekte werden gemieden. Danach bewertet `scoreSite` Ebenheit, Wasserzugang, Aussicht und Baugrund; erst dann beginnt
  der Entwurf.

### 2. Atelier: Konzept, Kritik, Revision (`giga/atelier.ts`, `masterplan/{review,revise}.ts`)

1. **Konzept.** Mit dem freien Schlüssel (Studio-Pfad) schlägt das Modell mehrere Ideen vor: Archetyp, Baukasten, Name,
   Geschichte, Radius, Regler. Für die Gründung eines neuen Großprojekts darf **einmal** der bezahlte Flaggschiff-Pfad
   (`milestone('macro-civilization-planning', {founding:true, newDistricts≥3})`) genutzt werden; er unterliegt beiden
   Tagesgrenzen und fällt bei Sperre nicht auf den bezahlten Schlüssel zurück. Ohne Modell (Kontingent erschöpft, kein
   gültiges JSON) entwirft ein regelbasierter Entwurfsgeber dieselben Kandidaten, passend zu Gelände und
   bisherigen Projekten (kein Archetyp/Baukasten doppelt hintereinander, `Experience.signatures`).
   **Der Stil folgt dem Biom** (`masterplan/biome.ts`, `biome-site.ts`): Aus den Biomen des Platzes entstehen Familienanteile
   (Ebene, Wald, Taiga, Schnee, Wüste, Badlands, Dschungel, Savanne, Sumpf, Gebirge, Küste, Kirschhain, Ozean, Pilz).
   Klimabaukästen haben ein hartes Tor: `sunlit_sandstone` und `terracotta_mesa` brauchen mindestens 40 % Wüste/Badlands/Savanne
   und mehr davon als Grünland, `jungle_ruin` mindestens 30 % Dschungel/Sumpf, `bamboo_grove` mindestens 25 % Dschungel oder
   50 % Wald/Kirschhain, `prismarine_deep` mindestens 35 % Ozean/Küste und `sakura_shrine` mindestens 50 %
   Kirschhain/Wald/Ebene. Ein gesperrter Baukasten wird weder angeboten (Prompt, `kitsFor`) noch übernommen: Antworten des
   Modells werden ersetzt, Zweitgedanken verworfen, Bezirks-, Gebäude- und Begleitbaukästen ebenso (`gateKits`, in den
   Generatoren `Builder.allowed`), und der Kritiker meldet `style_mismatch` (Schwere 3). Vor dem ersten Block prüft `fit`
   noch einmal.
2. **Kritik.** `reviewPlan` ist deterministisch und kostet keine Tokens. Sie prüft unter anderem: Gitterlook
   (`orthogonal`: Anteil der Straßenlänge und der Gebäude auf den 0°/90°-Achsen), Straßenhierarchie, Türen zur Straße
   (`isolated`, `back_door`), Sackgassen, Überlappungen, Bauen auf Wasser oder Steilhang, Erdarbeiten je Säule, Straßen über
   Wasser, Zentrum und Dichtegefälle, Leere, Eintönigkeit und Wiederholung (`monotone`, `repetition`). Ergebnis ist eine
   Note von 0 bis 10 mit Fehlercodes samt Handlungsanweisung.
3. **Revision.** Mindestens 3, höchstens 8 Runden (`MIN_ROUNDS`, `MAX_ROUNDS`): Das Modell (oder die Regelrevision
   `revise.ts`) bekommt die Fehlerliste und ändert Regler, Archetyp oder Seed. Eine Änderung wird nur übernommen, wenn die
   Note nicht schlechter wird (höchstens −0,05), sonst bleibt der alte Plan. Frühestens nach der dritten Runde endet die
   Revision: wenn das Modell den Entwurf ab Note 6,5 billigt, wenn keine Verbesserung mehr gefunden wird, wenn der Entwurf
   Note 8,2 (`GOOD_ENOUGH`) erreicht, oder spätestens nach der achten Runde. Der Bot verbringt seine Zeit also
   am Zeichentisch und nicht auf der Baustelle.
   Jede Runde steht als Satz im Chronicle („Runde 3: 7,4/10 …“).
4. **Sichtprüfung.** Der Plan wird als Draufsicht gerendert (`planview.ts`, keine Engine nötig) und, wenn das Bildmodell
   verfügbar ist, einmal bewertet. Bei Note ≤ 5 wird mit den genannten Mängeln nachgebessert, sofern die Regelnote nicht
   sinkt. Die Bildprüfung läuft über den freien Schlüssel (`see` → `primary`), nie über den bezahlten. Bis der Schlüssel sie
   zulässt, wartet der Bot je 150 Sekunden (zusammen mit den Wartezeiten der Revision höchstens zwölfmal je Projekt, dann
   geht es ohne Bildprüfung weiter). **Das Design-Studio tritt dabei zurück:** Es erzeugt im Hintergrund einzelne
   Gebäudeentwürfe, teilt sich aber Schlüssel und Bildfenster mit dem Atelier, und seine großen Anfragen scheiterten live
   oft mit Serverfehlern (`Architect llm studio failed (http-server)`), die den ganzen Schlüssel jeweils ein bis zwei
   Minuten pausierten. Solange ein Projekt entwirft (Status `planning`), startet das Studio daher nichts
   (`GigaBuilder.designing`, geprüft in `SettlementLoop.studioTick`); ein Projekt, das sucht oder baut, hält es nicht zurück.
5. **Anpassung ans Gelände (`fit.ts`).** Der Plan wird auf den Höhen platziert; Straßen bekommen Längsneigung und
   Brücken über Wasser, Gebäude und Plätze werden terrassiert, Böschungen und Wälle laufen verrundet aus. Das Ergebnis
   ist ein `FitReport {earthworks, gradedColumns, moved, dropped, notes}`. Elemente, die nicht passen, werden verschoben
   oder gestrichen, nicht hineingequetscht.

### 3. Bauen (`giga/stamp.ts`, `giga/packages.ts`, `masterplan/compile.ts`)

**Zügig bauen, nachdem lange geplant wurde.** Mit Frontier und neuer Bridge setzt der Bot jede Kachel mit **einer**
Anfrage `build.stamp` (Schreibpfad v4, `docs/DATA_CONTRACTS.md`): bis zu 120.000 Blöcke, einmal vorab geprüft und in
Scheiben im Zeitbudget der Server-MSPT gesetzt. Der Bot muss dafür nicht am Bauplatz stehen und läuft nicht von Stand
zu Stand. Kacheln sind 64 × 64 Säulen, ein Schritt setzt bis zu drei Kacheln oder 30 Sekunden lang (`STAMP_*`), dann
folgt der nächste Schritt nach 2 s (`GIGA_BRISK` in `bot-runtime.ts`). Die Bridge verweigert einzelne Blöcke (Schutz,
Spielerbauten, Marker, Spieler im Weg) und zählt sie als `refused`, ohne abzubrechen; eine Kachel gilt als gebaut, wenn
höchstens max(8, 0,4 %) übrig bleiben. Fehler wirken so: `PAUSED`/`TPS`/`LIMIT`/`PLAYER_PRESENT`/`CONFLICT`/`JOURNAL`
halten die Kachel 20 s (60 s bei `LIMIT`) zurück; `UNLOADED`/`TIMEOUT` wiederholen viermal, dann gilt die Kachel als
teilweise; zweimal `INTERNAL` (etwa eine alte Bridge ohne `build.stamp`) schaltet das Stempeln 15 Minuten ab, und der
Bot baut mit dem Läufer-Pfad unten weiter. Die Kachel wird gegen die Höhenkarte als Welt kompiliert (`terrainReader`),
deshalb stimmen Luftblöcke, Erdarbeiten und Pflanzenabräumung.

**Planung gegen Bau, gemessen.** `GigaMeta.timing` hält fest, wann der Plan freigegeben (`fit`, der erste Block kommt als
Nächstes) und wann die letzte Kachel gesetzt wurde. Der Status zeigt `plan_min` (Gründung bis Plan) und `build_min` (Plan bis
Ende). Auf der synthetischen Welt der Tests dauert die Planung 19 Minuten und der Bau 3; ein Test verlangt mindestens das
Dreifache. Echte Werte liegen für Projekte vor, die nach dieser Änderung gegründet werden.

**Die Zustände gehen unter den Namen des Servers hinaus** (`paperState` in `project-batch.ts`, im Stempel wie im älteren
Pfad). Die Bridge prüft die Palette einer Anfrage vorab, und **ein einziger** Eintrag außerhalb ihrer Zulassungsliste
lässt sie die ganze Kachel mit `DENIED` abweisen. Genau das passierte live: Der Planer kennt `minecraft:chain` (Registry
1.21.4), Paper 26.x heißt den Block `iron_chain`, und die Liste kennt nur diesen Namen. Jede Kachel mit einem Kronleuchter,
einem Glockenseil oder Takelage fiel komplett aus (im Lauf 6 von 20 Stempeln). Offline reproduziert: über alle acht
Archetypen × 15 Stile × 3 Geländetypen enthielten 1 438 von 15 478 Kacheln (9,3 %) eine Kette, und das war der **einzige**
Zustand, den die statischen Regeln der Bridge (Zulassungsliste, Behälter, verbotene und interaktive Blöcke, Wasserstand)
ablehnen. `giga-stamp.test.ts` spiegelt diese Regeln und prüft jede Palette echter Pläne; ein Unterschied zwischen Planer
und Server fällt so in der CI auf, nicht erst nach Stunden im Betrieb. Dass die Registry des Planers (1.21.4) und die des
Servers sonst übereinstimmen, wurde gegen `minecraft-data` 26.1 geprüft: von den 485 zugelassenen Materialien fehlt nur
`chain`, und keines hat andere Zustandseigenschaften.

**Nachbessern.** Ein fertiges Projekt mit teilweisen Kacheln (`p`) wird **einmal** wieder geöffnet (`GigaBuilder.reopen`,
Merker `meta.mended`, nur bei einer Bridge mit `build.stamp`, sobald kein anderes Projekt läuft): Die Kacheln stehen
wieder auf der Liste, der Stempel ist idempotent und setzt nur den Unterschied. Danach schließt das Projekt leise
(`giga-mended`): kein neuer Fernweg, keine neue Pause, kein zweiter Eintrag in den Lektionen und kein Chat-Aufruf. Nur ein
Projekt, dessen Stil zum Gelände passt (derselbe Test wie bei der Überschneidungsprüfung), wird weitergebaut; die
Überschneidungsprüfung selbst entfällt in der zweiten Runde, denn das Projekt steht ja schon (sonst würden seine eigenen
Fernwege es aufgeben lassen). Kacheln, die erneut verweigert werden, bleiben teilweise und werden nicht noch einmal versucht.

**Warum eine Kachel abgewiesen wurde,** steht im Log (`Architect gigabuild stamp denied (<Wort>)`, Wörter: `allowlist`,
`invalid-state`, `unplaceable`, `interactive`, `duplicate`, `schema`, `data`, `no-actor`, `other`) und in der Chronik
(„Grund: …“, die feste Meldung der Bridge); die bestehende Zeile `stamp failed (DENIED)` bleibt unverändert.

Der ältere Weg (Rückfall, und für alle Werke ohne Frontier):

* Der Plan wird in **Kacheln von 40 × 40** zerlegt (`makeTiles`). Der Bot beginnt in der Mitte (Burg, Tempel) und arbeitet
  nach außen; leere Kacheln werden übersprungen.
* Pro Kachel entsteht ein Paket: `buildPackage` kompiliert **nur diese Kachel** deterministisch (Terraforming → Gewebe aus
  Straßen/Mauern/Feldern → Struktur → Detail), vergleicht mit der gelesenen Welt und schreibt nur Unterschiede. Ein
  Neustart erzeugt dieselben Blöcke; schon platzierte Blöcke werden nicht erneut gesetzt (getestet: idempotent).
* Pakete sind gewöhnliche Mehrphasen-Landmarks (`landmarkSite{n}`-Chunks in `architect_meta`, höchstens 60 Chunks,
  sonst wird die Kachel geteilt). Die Bridge überschreibt nur Luft, Pflanzen und natürliches Gelände (`writable`,
  `NATURAL_TERRAIN`); Gebautes bleibt unberührt.
* Gigabuild-Blöcke berühren **nie** die Zellentabelle der Stadt (`director.built`, `record`, `store`). Ein Abbruch oder
  Neustart verliert höchstens die laufende Kachel; sie wird als „teilweise“ (`p`) vermerkt und später nicht endlos
  wiederholt.
* Während eines aktiven Projekts baut der Bot keine „Improvisationshäuser“ auf der Baustelle, sondern wartet
  (`giga-waiting`) und läuft auf der kurzen Taktung (5 s statt 90 s).

### 4. Fernwege (`giga/route.ts`)

Ist ein Projekt fertig, entsteht ein Weg zurück zum Ausgangspunkt: ein A\*-Pfad über das vermessene Gelände. Steigung
(quadratisch), Wasser und dichter Wald verteuern ihn, zu steile Schritte sind gesperrt, und eine Brücke über offenes
Wasser darf höchstens `maxSpan` Blöcke lang sein (die Brückenplatte bleibt eben; als letzter Ausweg gilt ein Viadukt bis zu
120 Blöcken, siehe unten). Der Weg wird in Etappen gebaut; seine
Oberfläche folgt dem Baukasten. Er erscheint als Linie in der BlueMap („Fernweg“).

**Umweg.** Eine Etappe zielt zuerst in fünf Richtungen (0°, ±20°, ±40° neben der Linie nach Hause, 150 Blöcke weit). Findet
sich dort keine Route – ein See oder eine Bucht ist breiter als `maxSpan`, oder ein Steilhang versperrt den Weg –, gibt der
Bot den Fernweg nicht sofort auf. Mit der Weltkarte des Servers versucht er zuerst ein **Viadukt** (nächster Absatz); gelingt
das nicht, liest er ein zweites, größeres Fenster und prüft weitere
Endpunkte: bis ±80° zur Seite und kürzer (65 % und 40 % der Reichweite). Gewählt wird der **trockene** Endpunkt, der der
Heimat am nächsten liegt und von dem aus es mindestens `LEG_PROGRESS` (10) Blöcke näher an die Heimat geht (`legFallbackEnds`).
Damit dreht eine Straße nie um, und keine Etappe endet auf einem Steg im offenen Wasser. Erst wenn auch das scheitert, wird
der Fernweg mit `leg-route` aufgegeben. Beim Laufen ohne Weltkarte bleibt es bei den fünf Richtungen. Wie eine Etappe geplant
wurde, zeigt der Zähler `architect_giga_leg_route_{direct,viaduct,around}`.

**Viadukt.** Ist das Wasser breiter als die gewöhnliche Brücke (`maxSpan` 36), aber nicht breiter als `LEG_VIADUCT` (120
Blöcke), und liegt hinter ihm trockenes Land, überbrückt die Etappe es in einem Zug (`legViaductEnds`: geradeaus und leicht
seitlich, bei voller Reichweite und einem Fünftel kürzer; der Endpunkt muss trocken sein). Das Wasser verteuert die Route
weiterhin stark, ein trockener Weg im Korridor hat also Vorrang. Den Bau übernimmt der Brückengenerator des Gewebes
(`masterplan/fabric/bridge.ts`: Bogen, Balken, Bock oder Hängebrücke mit Pfeilern bis zum Grund). Im Test entsteht über einen
70 Blöcke breiten Kanal ein hölzerner Bock mit Fundamenten auf dem Flussgrund, Fahrbahn und Laternen (995 Blöcke im Kanal).

**Warum ein Weg endet.** Findet keine Variante einen Weg, wiederholt der Bot die Suche in dieselbe Richtung mit freier
Brückenlänge (bis 250 Blöcke), mit steilerem Gelände (Steigung bis 4 statt 1,25) und mit beidem (`routeBlocker`). Daraus
wird `water` (mit längerer Brücke käme die Suche an einen der Endpunkte; er kann selbst im Wasser liegen, `water` beweist also
noch kein trockenes Ufer in Reichweite), `cliff` (mit steilerem Gelände ginge es), `both` (nur mit beidem) oder `none`
(der Start ist eingeschlossen). Die Antwort steht an der Etappe (`leg.why`, dazu `leg.wet`, wenn der Start im Wasser lag),
erscheint im Status als `why:…` und `start:wet` und wird gelöscht, sobald die Etappe doch geplant wird. So lässt sich eine
Kette, die endet, von einer unterscheiden, die nie möglich war.

**Ein beschäftigter Server beendet den Weg nicht mehr.** Lehnt der Server die Vermessung einer Etappe vorübergehend ab
(`LIMIT`, etwa weil die TPS niedrig sind, `TIMEOUT`, `UNLOADED`, `PAUSED`), hält der Bot die Etappe 60 Sekunden an und fragt
dann erneut (`giga-leg-wait`; Zähler `architect_giga_leg_busy_<code>`). Nach 30 Pausen in Folge (rund einer halben Stunde) gibt er
die Etappe auf (`errors`), damit ein dauerhaft verweigernder Server nicht alles blockiert. Früher wechselte er bei jedem Fehler 15 Minuten lang zum
Laufen und wollte zum Start der Etappe gehen; der liegt weit außerhalb der Chunks, die der Bot geladen hat, jeder Sprung schlug
fehl, und nach sechs Fehlschlägen (`leg-start`) war der ganze Fernweg für immer beendet. Nur `INTERNAL` (eine Bridge, die die
Anfrage nicht kennt) schickt eine Etappe weiterhin zum Laufen.

**Zweiter Versuch.** Eine Etappe, die aufgab, bevor sie je geplant wurde (`leg.end` fehlt), wird **einmal** wieder geöffnet
(`GigaBuilder.resume`, `leg.retried`), sobald der Bot nichts anderes zu tun hat und die Bridge stempeln kann. Sie hat nichts
gebaut, also ist nichts rückgängig zu machen. Eine geplante Etappe und eine, die ihren zweiten Versuch hatte, bleiben, wie sie sind.
Lernt der Router etwas Neues, steigt `ROUTER_VERSION` (1 bis zum Umweg, 2 mit dem Viadukt), und eine Etappe, deren Versuch mit
einem älteren Router gemacht wurde, bekommt einen weiteren (`leg.router` hält die Version des Versuchs fest; fehlt es, gilt 1).
So erreicht eine Verbesserung auch Wege, die vorher endeten, aber nie öfter als einmal je Version.

### 5. Lernen (`GigaLessons`)

Nach jedem Projekt schreibt der Bot eine Lektion: Archetyp/Baukasten, Note, Zahl der Runden, offene Mängel, unvollständige
Kacheln. `GigaLessons` sammelt Verlauf (letzte 24), häufigste Fehlercodes, kurze Erkenntnisse (letzte 12) und die besten
Regler je Archetyp. Der nächste Entwurf meidet die zuletzt gebauten Kombinationen und startet mit den besten Reglern.
Das Gedächtnis liegt in `architect_meta`, nicht im Modell: Es wirkt auch ohne LLM.

## Das Paket `packages/masterplan`

| Baustein | Inhalt |
| --- | --- |
| `plan.ts`, `ctx`, `raster` | Vektorplan (`MasterPlan.elements`: Straße, Mauer, Platz, Feld, Hain, Park, Gebäude, Monument, Terrasse) und `PlanRaster`; Ebenen: terraform < fabric < structure < detail |
| `terrain.ts`, `terraform.ts` | `Heightfield`, Säulenplanung mit Böschungen und Gründung; Wasser, Eis, Gestein und Erze zählen als natürlich |
| `archetypes/` | 8 Layouts: `citadel_city` (Burg in der Mitte, Ringstraßen, Mauer, Felder), `temple_complex` (Prozessionsachse, Höfe), `organic_village`, `terraced_hill_town`, `harbor_town`, `fortress_stronghold`, `monastery_gardens`, `ruined_realm`. Dazu `Namer` (Namen je Baukasten) |
| `buildings/` | 47 Rollen × 15 Baukästen (`timber_town`, `gothic_stone`, `nordic`, `sunlit_sandstone`, `terracotta_mesa`, `sakura_shrine`, `jungle_ruin`, `deep_dwarven`, `harbor_brick`, `steam_copper`, `pale_elven`, `dark_fortress`, `bamboo_grove`, `prismarine_deep`, `royal_marble`); `designBuilding` zieht ein Genom (Maße, Dachform, Gliederung, Zierrat), `compileBuilding` baut es in **jedem Winkel** (nicht nur 90°) |
| `fabric/` | Straßen (Allee, Gasse, Ring, Prozessionsweg, Damm …), Mauern und Türme, Plätze, Felder, Haine, Parks, Brücken, Docks, 10 Baumarten, Bodenbelag |
| `monuments/` | Wahrzeichen (siehe unten) |
| `site.ts` | `scoreSite`, `rankArchetypes`, `pickSites` |
| `review.ts`, `revise.ts`, `fit.ts`, `planview.ts` | Kritiker, Revision, Geländeanpassung, Vorschau (PNG) |

Alles ist deterministisch aus Seed und Gelände; Rechenzeit ungefähr 0,6–1,7 s pro Gesamtplan.

### Wahrzeichen

Alle 19 Arten haben einen eigenen Baumeister (`designMonument` / `compileMonument`, deterministisch, in jedem Winkel,
Größe 16–160): `ziggurat`, `step_pyramid`, `temple_hall` (Säulenhalle, Hypostyl, ostasiatisch), `pagoda` (5–9 Stockwerke),
`keep`, `castle` (Ringmauer, Türme, Graben, Vorburg mit Brunnen, Kaserne, Stall, Schmiede), `gatehouse`, `cathedral`
(Kreuzform, Strebepfeiler, Rosette, Westtürme mit Spitzen), `amphitheater`, `obelisk_avenue`, `colonnade`, `round_tower`,
`lighthouse`, `henge`, `torii_avenue`, `mausoleum`, `observatory`, `colossus` (vier Posen), `fountain_court`.
`castle`, `keep`, `temple_hall` und `henge` kennen einen Regler `ruin` (0–1) für zerfallene, bemooste Fassungen.
Jede Art wird getestet auf: gültige und erlaubte Blockzustände, nichts außerhalb des Grundrisses, **keine schwebenden
Blöcke**, Determinismus und Kachel-Unabhängigkeit (zwei Fenster ergeben dieselben Blöcke).

## Karte und Beobachtbarkeit

Auf der BlueMap erscheinen Gigaprojekte als Fläche „Großprojekt“ (Titel, Geschichte, Archetyp, Fortschritt in Kacheln) und
Fernwege als Linie (`ConstructFootprint.title/story` sind optionale Erweiterungen, siehe `docs/DATA_CONTRACTS.md`).
Auch die Planung ist sichtbar: Während der Standortsuche zeigt die Karte die besten vier Kandidaten als „Entwurf“-Ringe
(„Kandidat 1: …“, Runde, Biom und Bauart in der Geschichte), nach der Wahl den gewählten Platz bis zum ersten Block
(`GigaBuilder.footprints`). Jede Idee, Revisionsrunde und Lektion steht zusätzlich im Chronicle (`director.note`).

## Betrieb

| Schalter | Wirkung |
| --- | --- |
| `ARCHITECT_GIGA=true` | schaltet Gigabuilds ein; erfordert `ARCHITECT_FRONTIER=true`, `ARCHITECT_BRIDGE_BUILD=true` und **kein** `AI_SETTLEMENT_BOUNDS` |
| Server | `FestasAIBridge` muss die zusätzlichen Materialien kennen (`allowed-materials`, `replaceable-materials`); Prüfskript: `node scripts/bridge-allowlist.mjs <config.yml> [--print]` |
| Server: Bot-Rechte | `build.allow-operator-bot: true` (der Bot hat OP; ohne das Flag verweigert die Bridge den Bau mit `CLAIMS_UNKNOWN`). Ohne die Bridge-Version mit `build.stamp` und `world.*` bleibt der Bot beim älteren Läufer-Pfad und der Erkundung zu Fuß |
| Server: Chunky | `world.pregen` startet Chunky nur über die Bridge (Befehle `chunky world/center/radius/shape/pattern/start`, Radius 64–2048, 120 s Abkühlzeit). Ist Chunky nicht installiert, meldet die Bridge `UNLOADED`, und der Bot wartet auf Gelände, das ohnehin entsteht |

Quota: Alles Routinemäßige (Konzepte, Revisionen, Namen, Bildprüfung) läuft über den freien Schlüssel mit dem bestehenden
Pacer; der bezahlte Schlüssel wird höchstens einmal je Projekt für das Gründungskonzept gefragt und nur, wenn beide
Tagesgrenzen es erlauben. Ohne Kontingent arbeitet der Bot mit den Regel-Entwürfen weiter (Null-Token-Pfad).

### Beobachten (`chat-pilot` Aktion `status`)

| Zeile | Bedeutung |
| --- | --- |
| `architect_goal=gigabuild` | der Weltdirektor hat das Großprojekt als Ziel gewählt |
| `architect_giga_next_min=N` | Minuten, bis nach dem letzten Projekt (fertig oder aufgegeben) ein neues gegründet werden darf |
| `architect_giga_projects=N`, `architect_giga=<status> stage:… [leg] archetype:… kit:… radius:… round:… best:… tiles_done:… partial:… todo:… blocks:… refused:… [mended:1] [plan_min:… build_min:…] [leg:N togo:N failures:N stuck:N [retried:1] [why:water\|cliff\|both\|none] [start:wet] \| failures:N] [macro:<phase>/<runde> field:N regions:geladen/gewünscht pregens:N restarts:N]` | Stand der jüngsten Projekte (nur Zahlen und feste Bezeichner): die drei neuesten großen Projekte zuerst, danach die drei neuesten Fernweg-Etappen (`leg`). `refused` zählt die von der Bridge verweigerten Blöcke, `mended:1` zeigt, dass die Nachbesserung gelaufen ist. `plan_min` ist die Zeit von der Gründung bis zum freigegebenen Plan, `build_min` die Zeit vom Plan bis zur letzten Kachel (Minuten; nur Projekte, die danach vollendet wurden). Bei einer Etappe nennt `leg:` ihre Nummer in der Kette, `togo:` die Blöcke bis nach Hause und `failures:` die fehlgeschlagenen Schritte in Folge und `stuck:` die gescheiterten Wege zum Start. Eine aufgegebene Etappe mit `stuck:6` sollte zum Start laufen (`leg-start`), mit `failures:8` brach sie an Fehlern ab, und mit beidem `0` fand sie keinen gangbaren Weg (`leg-route`); `retried:1` zeigt den zweiten Versuch, `why:` was sie dort aufhielt (`water` Wasser breiter als jede Brücke, `cliff` zu steile Hänge, `both` beides, `none` eingeschlossen) und `start:wet`, dass ihr Start im Wasser lag. Der `macro:`-Teil zeigt die Standortsuche (`survey`, `rank`, `refine`, `trial`, `detail`, `pregen`) |
| `architect_step_giga-*` | Zähler der Schritte: `giga-founded`, `giga-macro-survey`, `-ranked`, `-refined`, `-profile`, `-trial`, `-draft`, `-detail`, `-pregen*`, `giga-site-chosen`, `giga-site-rejected`, `giga-concept`, `giga-revised`, `giga-stamped`, `giga-mended`, `giga-tile-done`, `giga-stamp-wait` … (ohne `world.*`: `giga-scout-travel`, `giga-scout-loading`, `giga-surveyed`, `giga-package-queued`, `giga-package-done`) |
| `architect_giga_stamp_failed_<code>` | Anfragen `build.stamp`, die der Server mit diesem Fehlercode beantwortet hat (`TPS`, `LIMIT`, `PAUSED`, `PLAYER_PRESENT`, `UNLOADED`, `TIMEOUT` …) |
| `architect_giga_stamp_denied_<wort>` | warum der Server eine Kachel mit `DENIED` abgewiesen hat: `allowlist` (ein Block fehlt in der Zulassungsliste, der häufigste Fall), `invalid-state`, `unplaceable`, `interactive`, `duplicate`, `schema`, `data`, `no-actor`, `other` |
| `architect_giga_abandon_<grund>` | warum ein Projekt oder eine Etappe aufgegeben wurde: `clash` (Platz überschneidet Bestehendes), `errors` (acht Fehlschläge), `search` (die Kartensuche fand nichts), `tour` (Rundgang ohne Treffer), `leg-start` (Startpunkt des Fernwegs nicht erreichbar), `leg-route` (kein gangbarer Weg durch das Gelände, auch nicht mit Umweg) |
| `architect_giga_leg_route_{direct,viaduct,around}` | wie eine Fernweg-Etappe geplant wurde: `direct` in den fünf geraden Richtungen, `viaduct` mit einer langen Brücke über breites Wasser (bis 120 Blöcke, trockener Endpunkt), `around` mit Umweg (seitlich oder kürzer, trockener Endpunkt, mindestens 10 Blöcke näher an der Heimat) |
| `architect_giga_leg_busy_{LIMIT,TIMEOUT,UNLOADED,PAUSED}` | wie oft der Server die Vermessung einer Etappe vorübergehend ablehnte und die Etappe 60 Sekunden wartete |
| `architect_giga_unavailable_{survey,stamping}_<code>` | `world.*`-Abfragen bzw. Stempel, die der Server gar nicht annahm (älteres Plugin, Neustart, Limit); der Bot weicht dann 15 Minuten auf Laufen und Einzelblöcke aus |
| `architect_giga_step_failed_<stufe>` | Fehlschläge je Abschnitt (`scout`, `concept`, `revise`, `verify`, `fit`, `build`); nach acht Fehlschlägen wird das Projekt aufgegeben |
| `architect_giga_rejected_{wet,steep,unseen,unreachable,unsuitable}` | warum Plätze verworfen wurden; `architect_giga_site_quick`/`_score` zeigen die zuletzt gemessenen Prozentwerte (`_early` = Zwischenurteil mit Steilheit, Wasser und bekanntem Anteil) |
| `architect_giga_abandoned_{no-site,failed}`, `architect_giga_package_{complete,partial}` | abgebrochene Projekte, fertige und teilweise Pakete |
| `architect_bridge_relocation_denied_<code>` | warum der Server einen Sprung (Teleport zu einem geprüften Standplatz) abgelehnt hat (`BOUNDS`, `UNLOADED`, `CLAIMS_UNKNOWN`, `refused` …); abgelehnte Plätze kosten keine Wartezeit, der Kundschafter bietet bis zu vier Alternativen an |

## Live-Nachweis (Stand 19.12., Betrieb auf `mc.festas-builds.com`)

Gemessen mit der `chat-pilot`-Aktion `status` (Zähler, keine Koordinaten):

* Das Ziel `gigabuild` wird vom Weltdirektor gewählt; der Bot gründet Projekte, kundschaftet aus und setzt dabei Sprünge
  über die Bridge (`architect_bridge_relocated`), setzt nach einem echten Neustart fort und gibt Projekte ohne Platz auf.
* **Der erste Betrieb zeigte echte Fehler, die offline nicht sichtbar waren** und inzwischen behoben sind:
  * Der Server verweigerte weite Sprünge als `UNLOADED`; ein verweigerter Platz kostete trotzdem 60 s Wartezeit und das Laufen
    scheiterte meist → Leiter kürzerer Sprünge (110/84/60/38), Absagen ohne Wartezeit, Ausweichen in andere Richtungen
    bei Wasser.
  * Die Platzsuche (`findStance`) lehnte jede Säule mit Gras, Blumen oder Baumkronen ab; sie nimmt jetzt Bodenbewuchs ohne
    Kollisionsbox, einzelne Schneeschichten und Kronen darüber.
  * Ein Gebirge (43 % Steilhang) kostete einen ganzen Aussichtsring → Steilgrenze 35 % beim ersten Blick und ein
    Zwischenurteil nach fünf Punkten.
  * Die Zähler zeigen jetzt jeden dieser Gründe (`architect_giga_hop_*`, `architect_giga_stance_blocked_*`,
    `architect_giga_walk_*`, `architect_bridge_relocation_denied_<Code>`).
* Danach lief ein Projekt bis zum Bauen: Platz gewählt und bestanden, Entwurf (`terraced_hill_town`, drei Runden, 8,1/10),
  Prüfung, **erste Pakete gebaut (rund 15 000 bestätigte Blöcke)**. Der Entwurf lief deterministisch, weil das Freikontingent
  des Tages erschöpft war (`llm_free … paused:1`, der bezahlte Schlüssel wird nicht als Ersatz benutzt); nach 30 Minuten
  Wartezeit macht der Orchestrator ohne Modell weiter.
* Der Server lehnte einige Platzierungen ab (`unsupported-placement`: Pfade unter Treppen, Kerzen auf unteren Halbstufen).
  `VoxelWriter.settle()` erzeugt solche Blöcke nicht mehr. Abschnitte mit nicht platzierbaren Blöcken zählen als
  „unvollständig“ und werden nicht endlos wiederholt.

### Der Stempelbau mit Kartensuche (Plugin 0.6.0, erster ganzer Lauf)

Gemessen mit `status` (Zähler) nach dem Betrieb mit OP-Bot, `world.*` und `build.stamp`:

* **Platzsuche:** 320 Regionen à 512 × 512 Blöcke wurden über `world.macro` gelesen (rund 44 Regionen je Minute, 54
  Schritte `giga-macro-survey`), danach Rang → Profil (6 ×) → Verfeinerung → Probe → Entwurf (3 ×) → Detail (6 ×) und die
  Feinvermessung mit 5 776 Stichproben. Das ist reine CPU-Arbeit ohne Token. Gewählt wurde ein Platz mit
  `architect_giga_site_score=62:wet:6:steep:3:flat:47`: wenig Wasser, kaum Steilhang, viel flaches Land.
* **Planung vor dem Bau:** Konzept `harbor_town`, drei Revisionsrunden (`giga-revised=2`, `giga-revised-final=1`), Prüfung,
  Anpassung ans Gelände. Wo das Freikontingent kurz knapp war, wartete der Bot (`giga-waiting`), statt den bezahlten
  Schlüssel zu nehmen.
* **Bau:** 14 Stempel (`giga-stamped=14`), das Projekt war rund 17 Minuten nach der Gründung fertig (`giga-complete=1`),
  ohne dass der Bot einen Schritt lief oder einen Block selbst setzte. Danach begannen die Fernweg-Etappen: drei wurden
  fertig, eine wurde aufgegeben (`architect_giga_abandoned_failed=1`; den Grund zeigen erst die neuen Zähler
  `architect_giga_abandon_*`).
* **Ein echter Fehler, der erst live sichtbar war:** 6 Anfragen kamen mit `DENIED` zurück (`architect_giga_stamp_failed_DENIED=6`),
  die Kacheln blieben leer. Ursache war der Blockname `chain` (siehe „3. Bauen“). Behoben durch die Namen des Servers im
  Stempel, den Test über alle Paletten und die Nachbesserung, die die sechs Kacheln nachträglich setzt.
* **Die Nachbesserung live:** Nach dem Einspielen öffnete der Bot das fertige Projekt einmal wieder und setzte die sechs
  leeren Kacheln neu (`architect_step_giga-mended=1`, `giga-stamped=2`). Das Projekt stand danach bei `partial:0 todo:0`
  mit `mended:1`, 200 906 gesetzten Blöcken und 46 vom Server verweigerten; seit dem Einspielen kam kein `DENIED` mehr.
  Dabei startete weder ein neuer Fernweg noch eine neue Pause, und der Chat blieb still.
* **Ein zweites Projekt von Grund auf:** Das nächste Projekt (`monastery_gardens`, Baukasten `nordic`, Radius 130) wurde ohne
  Eingriff gegründet, gesucht, geplant und gebaut: 20 Kacheln, `partial:0 todo:0`, 112 048 Blöcke, `refused:0`. Die
  Stempel mit Paper-Namen laufen also auch auf einem frisch geplanten Projekt ohne Abweisung. Seine Fernweg-Kette endete wieder
  in einer aufgegebenen Etappe; der Grund ging mit dem Neustart des Containers verloren (die Zähler gelten je Container), deshalb
  zeigt der Status nun Nummer, Restweg und Fehlschläge jeder Etappe (`leg:N togo:N failures:N stuck:N`) aus den gespeicherten
  Zeilen. Beide bisher aufgegebenen Ketten haben dasselbe Zeilenbild (nie geplant, Radius noch 150). Wahrscheinlichste Ursache
  nach dem Code: eine vorübergehende Ablehnung der Vermessung schickte die Etappe zum Laufen (siehe „Ein beschäftigter Server
  beendet den Weg nicht mehr“); bewiesen ist das nicht, deshalb deckt die Änderung auch den Umweg und den zweiten Versuch ab.
* **Ein drittes Projekt mit gemessener Zeit:** Nach dem Einspielen von #157 (`release=c69004a`) gründete der Bot ein Projekt auf
  einem Dschungelplatz (`fortress_stronghold`, Baukasten `jungle_ruin`, Radius 138, Platzwertung 59, Standortsuche über 320
  Regionen in vier Runden): 21 Kacheln, `partial:0 todo:0`, 138 485 Blöcke, 37 vom Server verweigerte Einzelblöcke, kein
  `DENIED`. Der Status zeigt `plan_min:38.1 build_min:0.4`: Standortsuche und Planung dauerten gut 38 Minuten, das Stempeln
  aller Kacheln unter einer halben Minute (`giga-stamped=8`); der Server setzt die Blöcke danach in seinen Tick-Budgets
  weiter. Mindestens 13 dieser 38 Minuten stand das Projekt in der Stufe `verify` und wartete auf das Bildfenster des freien
  Schlüssels (um 16:09, 16:15 und 16:22 UTC noch dort). Der Schlüssel war zwischen 15:56 und 16:22 UTC bei vier von fünf
  Statusabfragen pausiert (`paused:1`, `strikes:1–2`), während die Serverfehler des Design-Studios von 1 auf 12 stiegen
  (`architect_llm_studio_failed_http-server`). Nach dem Code zählt ein 5xx als kurzer Quotenfehler und pausiert den ganzen
  Schlüssel; dass allein das die Wartezeit erklärt, ist nicht bewiesen. Seither tritt das Studio beim Entwerfen zurück
  (siehe „2. Atelier“, Punkt 4); ob die Wartezeit dadurch kürzer wird, zeigt das nächste Projekt.
* **Die Fernweg-Ketten endeten mit demselben Bild, auch nach dem zweiten Versuch:** Die Kette des Dschungelprojekts nach
  der ersten Etappe (Etappe 2, noch 1 831 Blöcke bis nach Hause) und die des Klosterprojekts bei Etappe 12 (noch 2 060
  Blöcke) endeten als `leg-route` mit `failures:0 stuck:0`. Es lag also weder an Fehlern noch am Weg zum Start, sondern an der
  Route: In den fünf Richtungen und auch mit Umweg fand sich keine. Der zweite Versuch (`retried:1`, #157) lief danach auf
  dem echten Server: Die Kette des Klosters kam von Etappe 12 bis Etappe 21 (noch 1 298 Blöcke), die des Holzstadtprojekts
  bis Etappe 14 (noch 1 719), die des Dschungels blieb bei Etappe 2 (noch 1 831), und alle drei endeten erneut. Die Ursache
  (Wasser oder Hang) war nicht zu sehen, denn der alte Code speicherte sie nicht; dafür gibt es jetzt `why:`, gegen breites
  Wasser das Viadukt, und `ROUTER_VERSION` gab diesen drei Ketten mit dem neuen Router einen weiteren Versuch. Der lief nach
  dem Einspielen von #159 (`release=6b89263`) binnen drei Minuten: alle drei Etappen (Kloster 21, Holzstadt 14, Dschungel 2,
  noch 1 298, 1 719 und 1 831 Blöcke bis nach Hause) endeten erneut als `leg-route` (`architect_giga_abandon_leg-route=3`),
  jetzt mit `why:water` und trockenem Start; `architect_giga_leg_route_viaduct` kam nicht vor, das Viadukt wurde also nicht
  gebraucht. Nach dem Code heißt `why:water`: Mit freier Brückenlänge erreicht die Suche einen der Endpunkte, aber er kann im
  Wasser liegen. Zusammen mit dem Fehlschlag des Viadukts (es braucht ein trockenes Ufer in Reichweite) spricht das für
  Wasser, das breiter ist als die Reichweite von 150 Blöcken; die Breite selbst ist nicht gemessen.
* **Freikontingent:** Ein Tageslimit-429 vom frühen Morgen sperrte den Schlüssel 24 Stunden lang, obwohl das Kontingent um
  08:00 UTC (Mitternacht Pacific) neu beginnt. Seit der Korrektur sperrt ein Tageslimit nur bis zur nächsten Erneuerung.
  Live bestätigt: unmittelbar nach dem Einspielen `paused:0`, und die Aufrufe stiegen sofort wieder.
* **Freie Modelle reihen sich auf (`freeLadder`, #161):** Das Tageslimit des Freikontingents gilt je Modell, der Router sperrte
  aber den ganzen Schlüssel, und fast alle Aufrufe liefen über ein Modell (`gemini-3.5-flash-lite`: 597 von 600 des Tages).
  Um 18:47 UTC stand der Schlüssel deshalb für weitere rund 13 Stunden still (`paused:1 blocked_min:795`), und das neue
  Projekt wartete im Konzept (`giga-waiting=42`, `architect_llm_studio_failed_quota=1`). Nach dem Einspielen
  (`release=872c12e`, 19:12 UTC) zeigte der Status `llm_free … paused:0 blocked_min:0 strikes:0`; die Sperre stand nur noch
  auf dem Planer-Modell (`llm_free_model_gemini-3.5-flash-lite_blocked_min=768`), die Migration beim Start hat sie also
  verschoben. Um 19:20 UTC waren es 14 abgerechnete Aufrufe mehr als sechs Minuten davor (581 → 595), ohne
  `architect_llm_*_failed_*`, während die Sperre des Planer-Modells weiterlief; die Aufrufe wurden also von den anderen
  freien Modellen bedient. Das wartende Projekt (`ruined_realm`, Kit `terracotta_mesa`) lief nach dem Neustart in rund zwei
  Minuten von Konzept über Revisionen (`giga-revised=2`, `giga-revised-final=1`), Prüfung und 9 Stempel bis `complete`
  (`plan_min:38.7 build_min:0.4`, 18 Kacheln, 43 383 Blöcke, `partial:0`); die Wegkette danach baut
  (`architect_giga_leg_route_direct=14`). Nicht zu sehen: ob dieses Projekt sein Konzept vom Modell oder aus der
  Regel-Rückfallebene bekam, und welches Modell welchen Aufruf bediente (das Ledger bucht unter dem angeforderten Modell).
* **Noch nicht live gesehen:** ein vollständig durchgelaufener Fernweg bis zur Heimat, ein Umweg oder ein Viadukt einer
  Etappe (`architect_giga_leg_route_{around,viaduct}`), das Warten bei beschäftigtem Server (`architect_giga_leg_busy_*`),
  ein Chunky-Vorladen (`giga-pregen`), der Blick auf die BlueMap
  (die Karte ist von der Build-Umgebung aus nicht erreichbar; belegt ist nur die Veröffentlichung über
  `architect_step_atlas-published`), ein zweites freies Modell, das sein Tageslimit erreicht (mehr als eine
  `llm_free_model_*`-Zeile), und die Erneuerung um 08:00 UTC. Die tatsächlichen Tageslimits je Modell sind unbekannt.

## Tests

* `packages/masterplan`: Fundament (Heightfield, Terraforming, Materialien), je Archetyp ein Plan auf Testgelände,
  Gebäude- und Gewebe-Generatoren, Wahrzeichen.
* `packages/bot-client/src/giga.test.ts`: Zustandsmaschine mit simulierter Welt (Gründung, Erkundung, Konzept, Revision,
  Anpassung, erstes Paket, Fertigstellung, Lektion, Fernweg), A\*-Routen (auch mit freier Brückenlänge und Steigung und die
  Einordnung, was eine Route verhindert: `water`, `cliff`, `both`, `none`), Kacheln, Paket-Idempotenz, Atelier mit
  kaputten Modellantworten.
* `packages/bot-client/src/survival.test.ts`: ein Paket läuft durch die echte Schleife (Entwurf bis `giga-package-done`),
  mit Neustart nach jedem Schritt, Platzwechsel des Bots und unveränderter Zellentabelle der Stadt; das Design-Studio wird
  nicht einmal gefragt, solange ein Projekt entwirft, und danach wieder.
* `packages/bot-client/src/giga-seek.test.ts`: die vier Runden der Standortsuche auf einer synthetischen Welt (Ozean,
  Gebirge, Wüste, Grünland, Heimatsiedlung), Verwerfen und Nachrücken, Chunky-Pfad, Regionsspeicher samt Gültigkeit,
  ein ganzes Projekt auf dem Stamp-Pfad samt Fernwegen, Verhalten bei `TPS`, `DENIED` und `INTERNAL`, Grund einer
  Abweisung in Log und Chronik, Nachbesserung (einmal, leise, mit Fernweg am Projekt, ohne Wiederholung), der Umweg einer
  Fernweg-Etappe um einen zu breiten See (trockener Endpunkt, Weg bleibt am Ufer), das Aufgeben ohne Ausweg, die Auswahl
  der Ausweichpunkte (seitlich oder kürzer, nie die geraden wiederholt, immer näher an der Heimat), das Warten bei
  vorübergehender Ablehnung der Vermessung (kein Laufen, keine Anfrage während der Pause, Aufgeben nach 30 Pausen), das unveränderte Laufen bei
  `INTERNAL` und der einmalige zweite Versuch einer nie geplanten Etappe (und ein weiterer, wenn der erste mit einem älteren
  Router gemacht wurde, nie öfter je Version); ein 70 Blöcke breiter Kanal wird von einem
  Viadukt überbrückt (Fahrbahn über dem Wasser, Stützen im Wasser bis zum Grund, Endpunkt am trockenen Ufer, keine zweite
  Vermessung nötig), und eine aufgegebene Etappe nennt ihren Grund (`none` in der Grube, `water` auf der Insel).
* `packages/bot-client/src/giga-stamp.test.ts`, `giga-survey.test.ts`: Stamp-Anfragen (Kompilierung gegen die
  Höhenkarte, Teilung, Ordnung, Blocknamen des Servers samt Prüfung jeder Palette echter Pläne gegen die statischen Regeln
  der Bridge, ein Viadukt über 109 Blöcke Wasser in jedem Baukasten mit Fahrbahn über dem Wasser und Stützen darin,
  Grundwort einer Abweisung) und der Anschluss an `world.*` (Fensterung innerhalb der Grenzen, Höhenkarte,
  Fehlercodes, Takt, Wiederholung bei `LIMIT`).
* `packages/masterplan/src/macro.test.ts`, `macro-view.test.ts`: Weltkarte, Ranking, Ansicht. Java: `StampDataTest`,
  `WorldMathTest` (Gradle `stampDataTest`, `worldMathTest`).

## Ehrliche Grenzen

* **Reichweite und Tempo.** Der Läufer-Pfad (Rückfall) setzt 128 Blöcke je Tick und der Bot erreicht 47 Blöcke; der
  Stamp-Pfad kennt diese Grenze nicht, sein Tempo hängt von der Tickzeit des Servers ab (Zeitbudget 14 ms je Tick bei unter
  20 ms Durchschnitt, dann 8, 4, 1,5 und 0,5 ms). Sehr große Projekte brauchen trotzdem Stunden, nicht Minuten.
* **Java-Seite nur teilweise geprüft.** `StampData` und `WorldMath` haben Tests; `StampService` und `WorldService`
  (Bukkit-Anbindung) wurden gegen die Paper-Quellen übersetzt und mit einer Attrappe geprüft, nicht gegen einen echten
  Server. Offen bis zum Live-Test: Verhalten von `getChunkAtAsync(.., false)` bei nicht erzeugten Chunks, das
  Weltordner-Layout (`region` oder `dimensions/minecraft/overworld/region`, sonst Probe um den Spawn), die Syntax der
  Chunky-Befehle und der Durchsatz des Stempelns in noch nicht erzeugten Chunks.
* **Die Standortwahl ist regelbasiert.** Die Karte liefert Höhe, Wasser, Rauheit, Bäume, Bebauung und Biom je 32 × 32
  Blöcke; Aussicht, Gestein unter der Oberfläche und Höhlen sieht erst die Feinvermessung (Säulen). Eine
  Bildbewertung der Weltkarte gibt es nicht.
* **Live nur teilweise belegt** (siehe „Live-Nachweis“): Platzsuche über die Weltkarte, Planung, Stempelbau, ganze
  Projekte und die Nachbesserung liefen auf dem echten Server; ein bis zur Heimat durchgebauter Fernweg, ein Umweg, ein
  Viadukt und das Vorladen mit Chunky wurden live noch nicht gesehen. Das Viadukt ist nur auf synthetischem Gelände belegt
  (ein 70 Blöcke breiter Kanal im Ablauf, ein 109 Blöcke breiter in jedem Baukasten für die Paletten).
* **Fernwege über Meer und große Seen gibt es nicht.** Drei Ketten, die im Betrieb an Wasser endeten, blieben auch mit dem
  Viadukt (bis 120 Blöcke Brücke, trockenes Ufer in 120 bis 150 Blöcken Reichweite) bei `why:water` hängen: Wasser, dessen
  Ufer die Etappe nicht erreicht. Das ist plausibel offenes Meer oder ein großer See, aber nicht bewiesen. Eine Etappe
  zielt immer geradewegs Richtung Heimat und kennt die Landverbindung nicht; sie folgt keiner Küste um ein Meer herum, und
  die Standortwahl fragt nicht, ob der Platz über Land mit der Heimat zusammenhängt. Beides ließe sich mit der Weltkarte
  lösen (Wasseranteil je 32 × 32 Blöcke, also eine grobe Landroute zur Heimat), ist aber nicht umgesetzt. Zu steile Hänge
  (`cliff`) werden ebenfalls nicht überwunden; ob sie je eine Kette beendeten, zeigt `why:`.
* `mining_town` (Bergbaustadt) ist als Archetyp **nicht** umgesetzt; `ruined_realm` hat teils große Mauerlücken, die
  Pilgerstadt des Tempelkomplexes ist dünn besiedelt.
* Dächer in ungewöhnlichen Winkeln (z. B. 37°, 133°) sehen unruhiger aus als in 0°/45°/90°; Höfe können Nachbargrundstücke
  berühren. Der Platz ist dicht bepflanzt.
* Die Sichtprüfung ist nur so gut wie die Vorschau (Draufsicht/Isometrie); sie ersetzt keinen Spaziergang.
