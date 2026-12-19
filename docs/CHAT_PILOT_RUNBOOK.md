# Betrieb des autonomen Architekten auf Hetzner

`chat-pilot` ist der historische Dienstname. Die Produktion ist **kein Chat-Test**:
`ARCHITECT_ENABLED=true`, `ARCHITECT_FRONTIER=true` und `ARCHITECT_BRIDGE_BUILD=true`
aktivieren die fortlaufende Planung und Bauausführung. Projekt `festas-chat-pilot`
enthält nur `bot`. Paper und Redis laufen separat. Kein weiterer öffentlicher Port.
Für isolierte Testjobs siehe [BOT_OPERATIONS](BOT_OPERATIONS.md).

## Release und Erststart

1. **Offline prüfen:** Im Checkout mit Node 22 und Compose v2 `npm ci` und
   `npm run pilot:preflight` ausführen. Mit vollständig gefülltem Cache funktioniert
   auch `npm ci --offline`. Der Preflight baut und prüft alle Workspaces, validiert
   Compose, simuliert den Hostwechsel einschließlich fehlerhafter Secrets und prüft
   den gefilterten SQLite-Status. Keine Verbindung zur Spielwelt, zu Gemini oder zum
   Host. Java 25/Gradle 9.3.1: `gradle -p plugins/paper-ai-bridge build`.
2. **Revision prüfen:** `ci-deploy.yml` prüft Branches und PRs. Nur ein erfolgreicher
   Lauf für den aktuellen `main` bei Push oder manuellem Dispatch darf den Dienst
   ausrollen. Auf einem Feature-Branch führt manuelles Dispatch nur den Build aus.
   Falls ein automatischer Lauf auf Freigabe wartet, den Lauf für denselben SHA
   im dafür vorgesehenen Actions-Workflow prüfen, nicht einen älteren grünen Stand.
3. **Host:** Im Environment `production` müssen der unprivilegierte `SSH_USER`,
   `SSH_HOST`, `SSH_PORT`, der gepinnte `SSH_KNOWN_HOSTS`-Eintrag und das
   `SSH_PRIVATE_KEY`-Secret vorliegen. Der Dienstbenutzer braucht einen eingerichteten
   Docker-/Compose-Zugang und Zugriff auf das private Spiele-Redis. Keine pauschale
   Rechteerweiterung. `chat-pilot.yml` → `preflight` prüft den Host, nicht die Spielwelt.
4. **Bot deployen:** Nach grünem `main`-Build geschieht dies automatisch oder per
   `chat-pilot.yml` → `deploy`. Das Skript prüft, dass `main` nicht weitergelaufen
   ist, überträgt den Git-Stand nach `~/festas-ai-architect/releases/<sha>` und die
   Secrets getrennt über SSH-stdin. Der Image-Build erfolgt **vor** dem Stop des
   alten Dienstes. Danach wechselt `current` und nur der Bot wird neu erstellt.
   Keine zwei gleichzeitigen Microsoft-Sitzungen. `restart: unless-stopped`,
   schreibgeschütztes Root-Dateisystem, 768 MiB, eine CPU, persistentes `/data`.
5. **Paper aktivieren:** In `FestasMinecraftServer` den Workflow `deploy-ai-bridge.yml`
   auf `main` verwenden. Er prüft erfolgreiche AI-CI auf dem exakten AI-SHA, baut
   unabhängig die JAR, prüft SHA-256 und beide `main`-Stände. Eine vorhandene JAR wird
   gesichert, die neue liegt bis zum Neustart in `plugins/update/`.
   Der normale Survival-Sync aktualisiert Konfiguration, nicht die JAR. **Nicht**
   die 90-RPC-Konfiguration mit der alten 0.2-Bridge neu laden. Beide Änderungen
   beim selben Survival-Neustart aktivieren. Regulär 03:55 Europe/Berlin,
   alternativ `restart_survival=true` mit Spielervorwarnung, Speichern und
   Wings-Neustart bzw. CMI-Fallback. Kein globaler Proxy-Neustart nötig.
6. **Abnahme:** Erst nach getrennter Prüfung des laufenden Bots und des tatsächlich
   geladenen Plugins von Aktivierung sprechen. Ein Staging-Marker ist kein Nachweis.

## Konfiguration und Anmeldedaten

`deploy/chat-pilot.env` enthält nicht geheime Vorgaben. Beim Deploy ergänzt der Bot
fehlende Einstellungen in `~/.config/festas-ai/chat-pilot/pilot.env`; eigene Werte
bleiben bestehen. Ausnahme: historische Vorgaben von 20.000/200.000 Tages-Tokens,
0,25 USD und 20 Minuten Planungsintervall werden auf die aktuellen Vorgaben migriert.
`.env.chat-pilot.example` ist nur für Offline-Tests. Keine Secrets in eine Env-Datei,
Kommandozeile, Git, Artefakte oder öffentliche Actions-Logs eintragen.

| Actions-Secret | Compose-Quellpfadvariable | Datei unter `/run/secrets/` |
| --- | --- | --- |
| `GEMINI_API_KEY_FREE` | `GEMINI_FREE_API_KEY_SOURCE` | `gemini_api_key_free` |
| `GEMINI_API_KEY` | `GEMINI_API_KEY_SOURCE` | `gemini_api_key` |
| `AI_BOT_REDIS_PASSWORD` | `REDIS_BOT_PASSWORD_SOURCE` | `redis_bot_password` |

`scripts/chat-pilot-remote.sh` setzt diese Pfade für Compose. Die Quelldateien liegen
im geschützten `secrets`-Verzeichnis; eine netzwerklose UID-Zuordnung gibt dem
Containerbenutzer `node` schreibgeschützte Laufzeitkopien (`0400` in `runtime`).
Beide Gemini-Dateien müssen vorhanden und verschieden sein. Nie die bezahlte Datei
als Ersatz verlinken. Der Redis-User des Bots ist `ai_bot`, nicht `ai_bridge`.
Das lokale Compose-Subnetz darf den Weg zum privaten Spiele-Redis nicht überlagern.

Beim ersten Microsoft-Login nur im interaktiven Terminal des autorisierten
Dienstkontos `~/festas-ai-architect/current/scripts/chat-pilot-remote.sh login-code`
aufrufen und den offiziellen Device-Flow abschließen. Den Code nicht weitergeben.
`/data/auth-cache` und `/data/architect.sqlite` liegen im selben persistenten Volume.
Der Client verbindet sich mit `MC_AUTH=microsoft`, `MC_BOT_PROTOCOL_VERSION=1.21.4`
über Velocity/ViaVersion/ViaBackwards und wechselt aus der Lobby mit `/server survival`.
Keine direkte Backend-Verbindung oder Offline-Auth. Der Bot ist weder OP noch Creative.

## Betrieb beobachten

Die folgenden Dispatches setzen den aktuellen `main`-Stand voraus und ändern die
Welt nicht. Im jeweils zugehörigen Actions-Lauf die gefilterten Werte prüfen:

```sh
gh workflow run chat-pilot.yml --repo github.com/Festas/FestasAIArchitect --ref main -f action=status
gh workflow run deploy-ai-bridge.yml --repo github.com/Festas/FestasMinecraftServer --ref main -f diagnose=true
```

| Prüffrage | Erwartete Evidenz |
| --- | --- |
| Läuft die richtige Version? | `release` entspricht dem AI-SHA, `bot_state=running`, Startzeit, kein wachsender Fehlerzähler. Auf Survival stimmt die SHA-256 der aktiven `FestasAIBridge.jar` mit `INSTALLED_VERSION` überein. Eine JAR nur unter `update/` ist noch nicht aktiv. |
| Ist der Spieler wirklich da? | `route_confirmed=1` allein genügt nicht. `bot_in_survival=true` aus der aktuellen Paper-Abfrage und `dedicated_bot_is_operator=false` ergänzen den Nachweis. Bei fehlender Bestätigung erst Login, Routing, Welt und Neustart prüfen. |
| Ist die Bridge bereit? | `survival_running=true`, `Enabling FestasAIBridge v0.5.0`, `bridge_enabled=true`, `bridge_loaded=living-details=true; displace-water=true; slice-ceiling=128`, `bridge_atlas=true`, `bridge_trail=true`, `atlas_bluemap=found`, `Architect build bridge is running`. Dateiinhalte sind kein Beleg für geladene Werte. |
| Arbeitet der Bot? | `architect_skills` mindestens 23, `architect_goal`, `architect_survey_tiles`, `architect_orders`, `architect_visionQueue`, `architect_details`, `architect_constructs_*`, `architect_renewal_retries`, `architect_landmark_phase`. Archivzähler wachsen erst nach tatsächlichen Beobachtungen. |
| Erscheint der Atlas auf BlueMap? | `architect_atlas_published` zählt gesendete Revisionen im Logfenster, `architect_atlas_bluemap_active` bzw. `_absent` zeigt, ob BlueMap beim Anwenden bereit war. `architect_atlas_unavailable` heißt: ältere Bridge oder keine Antwort (neuer Versuch nach 5 Minuten). `architect_atlas_rejected_<CODE>` (`PAUSED`, `BOUNDS`, `LIMIT`, `TIMEOUT`, `INTERNAL`) nennt die Ablehnung. Sichtprüfung: Workflow `BlueMap screenshots` im Server-Repo und `…/maps/<map>/live/markers.json` mit den Sets `festas-atlas-*`. |
| Wer wurde beurteilt? | `architect_legacy_audited` zählt importierte Altbauten, `architect_visual_reviews` archivierte Werke mit visueller Note. `architect_studio_vision-judged` zählt angenommene Bildurteile der Warteschlange im aktuellen Logfenster, nicht alle Einträge des Archivs. |
| Verändert sich die Welt? | Zwei Proben **desselben Starts** vergleichen: `bridge_perf` enthält `mspt_us` (÷1.000 = ms), `tps_100` (÷100 = TPS), `next_slice`, `placed` (v2 ohne Undo) und `peak_slice_us`. Zunahme mit `architect_bridge_confirmed_blocks` sowie Schreib- und Leseschritten abgleichen. Diese Zähler haben unterschiedliche Bezugszeiträume. |
| Was kosten die Aufträge? | `gemini_keyfile_errors=0`, `llm_free` (gleitende RPM/TPM/RPD, `paused:1` mit `blocked_min:` Restdauer der Sperre in Minuten und `strikes:` Zahl der Drosselungen in Folge), `llm_free_model_<name>_blocked_min` (nur wenn das Tageslimit eines einzelnen freien Modells verbraucht ist; die anderen freien Modelle arbeiten weiter, der Schlüssel gilt erst bei `paused:1` als gesperrt), `llm_paid` (neue Reservierungen getrennt von übernommenen Altwerten), `llm_today_*`, `llm_limit`. `unknown` bleibt im Budget. Keine Rohprompts oder Rechnungsdaten veröffentlichen. |

Der Status aggregiert Containerlogs bis 24 Stunden rückwärts und liest SQLite
schreibgeschützt. Nach Containerwechsel beginnen Logzähler neu. Null ist kein Beweis,
dass ein Fehler nie auftrat. Beim Beobachten von Survival keine Rohlogs, Spielernamen,
Chattexte oder Positionsdaten übernehmen.

### Schematic-Bibliothek (optional)

Der Architekt kann fertige Schematics (Sponge `.schem`, WorldEdit/FAWE, v1–v3, oder Litematica `.litematic`, v5–v7,
alle Regionen) als Bauart `schematic` wählen.
Das Verzeichnis `schematics/` liegt neben der SQLite-Datei des Bots (also im persistenten Datenvolumen) und
**ist beim Auslieferungsstand leer**; solange keine passende Datei darin liegt, wird die Art nicht angeboten.
Es zählen höchstens 64 Dateien mit Namen `[A-Za-z0-9][A-Za-z0-9 _.()-]*.schem` oder `….litematic`, die auf eine 20×20-Parzelle
und 96 Blöcke Höhe passen; ein Neuabgleich erfolgt alle 5 Minuten, Symlinks werden ignoriert.
Vor dem Ablegen prüfen: `npm run schematic -- inspect <datei>` meldet Maße, Blockzahl und je Material, was die
Survival-Palette verwirft (Exit 0 passt, 2 zu groß für eine Parzelle, 1 Datei ungültig, 64 falsche Verwendung). Nur Dateien mit passender Lizenz
ablegen. `npm run schematic -- export <archetyp> <ziel>` schreibt einen eigenen Entwurf als Sponge v3 (`.schem`) oder, bei der Endung `.litematic`, als einregionige Litematica-Datei v6.

## Was weiterläuft, wenn Gemini wartet

Die [Kostenregeln](SECURITY_AND_COST_CONTROL.md) gelten für Chat, Studio, Forschung,
Stadt- und Werkzeugentwurf. Standardmäßig nutzt der Bot Flash-Lite auf dem Free-Key.
Der bezahlte Key darf nur begründete Meilensteine finanzieren. Keine automatische
Eskalation bei Quote, ungültiger Antwort oder Timeout. Das Flag `ARCHITECT_MODEL_POOL`
erlaubt nur diese Route, keinen Rollenpool. Eine bezahlte Tagesgrenze auf null
deaktiviert sie. Bestehende Altreservierungen können sie bis zum nächsten UTC-Tag sperren.

Der reguläre Planungstakt liegt bei höchstens 90 s, der Charter-/Rezeptaufruf hat
einen eigenen Mindestabstand von sechs Minuten. Das Studio arbeitet parallel:
DesignScript, zwei isometrische Ansichten, Kritik, maximal vier Runden, Ziel 8/10,
Bau ab 6/10. Kapitel warten höchstens drei Stunden auf einen Studioentwurf.
Die Bibliothek enthält Entwurf und Nachkritik. Gelernte Motive und mutierte
Hausrezepte sind auch ohne Modell verfügbar. Die Recherche sammelt frühestens alle
45 Minuten bereinigte Prinzipien, nie Anweisungen.

`ARCHITECT_FRONTIER` erweitert die Arbeit auf die WorldBorder, sofern keine engeren
`AI_SETTLEMENT_BOUNDS` gelten. Nach Gründung wählt der Director Aufklärung, Städtebau,
Verbindungen, Erneuerung oder Beurteilung. Eine 3×3-Expedition nutzt 18 einzelne
Terrain-/Volumenabfragen. Das 30-s-Ausführungsrecht kann bei Fortschritt innerhalb
eines 120-s-Fensters erneuert werden. Nach Verlust ist zuerst der Istzustand maßgeblich.

`ARCHITECT_GIGA=true` (benötigt Frontier und Bridge-Bau, ohne `AI_SETTLEMENT_BOUNDS`) schaltet Gigabuilds ein: Nach
mindestens sechs gewöhnlichen Bauten und drei Stunden Pause liest der Bot über `world.*` die Weltkarte (Regionen von
512 × 512 Blöcken, bis 4.500 Blöcke von der Heimat), bewertet Plätze in vier Runden, plant dort in mindestens drei Runden
und setzt das Ergebnis mit `build.stamp` Kachel für Kachel vom Server aus, samt Fernweg. Ohne die neue Bridge sucht und
baut er wie früher zu Fuß (380–900 Blöcke, 40 × 40-Pakete). Solange ein Projekt läuft, baut er keine gewöhnlichen Häuser.
Voraussetzung ist eine Bridge mit der erweiterten Materialliste und `build.allow-operator-bot: true`. Was `status` dazu
zeigt (Projekte, Abweisungsgründe, Nachbesserung), steht unter „Beobachten“ in [`GIGABUILD.md`](GIGABUILD.md).

`ARCHITECT_BRIDGE_BUILD` setzt über Paper, auch wenn nicht genug Baumaterial im
Inventar liegt. Vorhandene Gegenstände können abgezogen werden. Im alternativen
physischen Survival-Pfad beschafft `AUTONOMOUS_SURVIVAL` Material aus Forst und
Steinbruch, `HYBRID_DEPOT` nutzt zusätzlich ein Depot. Such-, Zugangs-, Werkzeug- und
Rezeptprobleme zeigen `architect_grove_search_*`, `architect_harvest_*`,
`architect_physical_quarry-*`, `architect_physical_craft-*` und `architect_job_return_*`.
Begonnene Terrassen und Nachpflanzungen bleiben gespeichert.

## Fehlerfälle und Eingriffe

- **Kein Fortschritt:** Nach Schreiben, Bestätigung, Teilabgleich oder gezielter
  Rückstellung wartet der Bot je zwei Sekunden, bei anderer aktiver Arbeit fünf.
  Eine Phase sendet bis 512 Ziele,
  sonst bis 96. Ein `BOUNDS` kann die Clientreichweite vorübergehend von 47 auf fünf
  senken. Bei eindeutiger Stützablehnung stellt er nur das abgelehnte Ziel drei
  Minuten zurück (`architect_bridge_isolated_<material>`). Bei mehrdeutigem
  `DENIED`/`CONFLICT` prüft er 45 s lang Einzelziele. Fehlende Stützen oder nicht
  geladene Chunks zuerst prüfen. Bei unerreichbaren Stellen kann `relocate` den Bot höchstens
  192 Blöcke zu einem geprüften Standplatz versetzen.
- **Teilantwort:** `architect_step_bridge-reconciled` zählt frisch abgeglichene
  Mischpakete. `architect_bridge_confirmed_blocks` zählt darin nur erfüllte Ziele,
  nicht pauschal die Paketgröße. Unerledigte Ziele bleiben im laufenden Bauauftrag.
- **Uferpflanzen:** `architect_gardens=active:… partial:…` zählt archivierte Großgärten,
  nicht einzelne Zellen. `architect_step_garden-replant-queued` bedeutet, dass Rezept,
  Drehung, Ist-Maske und alle neun Parzellen zusammenpassen. Erst
  `architect_step_garden-replanted` bestätigt den gesamten Garten.
  `garden-replant-partial` oder `garden-replant-stale` bedeutet, dass die Gesamtprüfung
  unvollständig war bzw. die Parzelle nicht mehr passt. Nicht per Datenbank freigeben.
  `architect_garden_deferred_*` unterscheidet unklare Zuordnung (`parcel`, `recipe`),
  Gelände außerhalb der Zone (`footprint`), fehlende Sicht (`unloaded`), weitere
  Bauschäden (`structure`) und ungeeignete oder belegte Pflanzstellen (`bed`).
- **Antwortverlust:** `bridgePending` bleibt bis zur Rücklesung erhalten. Nach maximal
  60 s über der Deadline prüft der Loop die restliche Baustelle weiter. Erst die
  Abschlussprüfung entscheidet zwischen `built` und `partial`. Standortdetails v3
  verwenden persistente Quittungen bzw. den echten Istzustand. Nach drei Versuchen
  ohne Fortschritt bleibt das Ergebnis ausdrücklich unvollständig.
- **Bildkritik:** `architect_llm_vision_failed_*` und `architect_llm_studio_failed_*`
  zeigen nur die Fehlerkategorie. Ein 429 pausiert den Free-Zugang. Technische
  Einzelfehler stellen die Bildprüfung für 2 bis 60 Minuten zurück; andere Werke
  können vorziehen. `architect_studio_vision-malformed` bezeichnet hingegen eine
  erhaltene, aber ungültige Antwort. Keine dieser Situationen aktiviert das Flaggschiff.
- **Abriss:** Das Archiv muss die genaue Ist-Maske liefern. Für Altbauten entsteht
  sie aus einem eindeutig zugeordneten Rezept und einer vollständigen Live-Sichtung.
  Bei Restblöcken oder unbekannten Zielen bleibt die Fläche belegt. Ein exakter
  Wiederholungsplan wird für den nächsten Tag aufbewahrt. Keine Baustelle durch
  Löschen von SQLite-Einträgen freigeben. Erfolgreiche Ruinen bleiben bewusst stehen.
- **Not-Aus:** `/architect pause` in der autorisierten Paper-Konsole, anschließend
  bei Bedarf `chat-pilot.yml` → `stop`. `/architect status` kontrollieren; erst nach
  Klärung `resume`. `/architect undo <jobId>` gilt nur für den zugehörigen v2-Job.
  Keine pauschale Wiederholung, kein `down --volumes`. Beim Tod des Bots Schutz und
  Einstiegspunkt prüfen, nicht mit OP oder Creative umgehen.
- **Wiederanlauf:** Bei gestopptem Bot SQLite samt WAL und Auth-Cache geschützt
  sichern. Nur einen geprüften, kompatiblen Release verwenden, die vorhandenen
  Volumes erhalten und nach Start beide Diagnosen wiederholen. Keine alte Bridge
  mit der neuen 90-RPC-Konfiguration starten. Bei kompromittierten Credentials den
  Zugang am Anbieter widerrufen, über Actions rotieren, nicht im Log untersuchen.
