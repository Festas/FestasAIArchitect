# Manuell genehmigter Chat-only-Pilot

## Status und Sicherheitsgrenzen

Das Runbook beschreibt den Erststart sowie den automatischen Folge-Deploy (Abschnitt 4b).
Ein grüner Build allein belegt weder Spielweltzugriff noch die Aktivierung der Bridge.

`ARCHITECT_BRIDGE_BUILD=true` ist die produktive Bauoption ohne Rohstoffengpass:
Die Paper-Bridge setzt bis zu 16 passende Blöcke des gespeicherten Auftrags pro Batch,
auch ohne Materialvorrat, OP, Creative oder FAWE. Vorhandene Gegenstände werden abgezogen.
Sie prüft Claims, Spielerabstand und Weltgrenze und protokolliert Änderungen im Undo-Journal.
`architect_bridge_confirmed_blocks` zählt per Paper oder Client bestätigte Blöcke. Bei unklarem Ausgang wartet der Bot auf verifizierbaren
Ist-Zustand (`bridge-review`), statt Schreibversuche blind zu wiederholen.
`ARCHITECT_BRIDGE_REACH` (Produktion 47) erlaubt Batches bis zu diesem Abstand vom Bot; die Bridge
muss dazu `build.reach` (Produktion 48, Standard 6) gesetzt haben. Ältere Bridges antworten mit `BOUNDS`,
dann fällt der Bot für 10 Minuten auf 5 Blöcke zurück. Im WorldBorder-Modus darf die Bridge neben Luft auch
in `build.replaceable-materials` gelistetes natürliches Terrain ersetzen (journalisiert, claim-geprüft).
Mit `build.replace-own-builds: true` darf sie außerdem eigene, früher per Bridge gesetzte Blöcke umbauen
(Eigentums-Ledger plus einmaliger Journal-Backfill; Claims bleiben erzwungen).
Ein Batch ohne verifizierbaren Readback blockiert höchstens 60 s nach seiner Deadline
(`architect_bridge_readback_expired`); die Abschlusskontrolle des Bauplatzes erfasst Reste.
Scheitert der Fußweg zum Bauplatz, versetzt die Bridge den Bot per `relocate` höchstens einmal pro
Minute an den besten Standplatz neben dem Auftrag (`architect_bridge_relocated`). Paper prüft dabei
Bauzone, WorldBorder, Claim `ALLOWED`, maximal 192 Blöcke Horizontaldistanz und einen sicheren Stand
(fester Boden, zwei freie Blöcke, keine Lava/Wasser/Magma/Kakteen). Der Bot bekommt dafür weder OP noch Creative.
Im WorldBorder-Modus braucht jeder Bridge-Block wie beim Setzen von Hand einen nicht-flüssigen Nachbarn an
irgendeiner Seite (Dachüberstände, Stürze). Lehnt Paper einen Batch ab (`architect_bridge_denied_<grund>`),
sendet der Bot 5 Minuten lang Einzelblöcke; ein einzeln abgelehnter Block pausiert 3 Minuten, bis Nachbarn stehen.
Kann Paper einen Batch nicht zurücklesen, gelten vom Server an den Client gesendete Chunks als Nachweis;
meldet Paper `UNLOADED`, versetzt die Bridge den Bot an die erste Straße des Auftrags zurück.
Batches wachsen nur von bestehenden oder zuvor im Batch gesetzten Nachbarn aus.

### Gestaltungsatelier

Im Bridge-Betrieb bewertet der Bot zwischen Bauaufträgen gespeicherte Entwürfe anhand von
Front- und Seitenansicht, lokalen Formen, Bautreue und Spielerzuspruch. Ältere Projekte ohne
gespeicherte Ansicht verwenden die geprüfte Katalogdatei. `architect_design_reviews` zählt
bewertete Entwürfe (1–10); `avg_vision` bleibt die Übereinstimmung mit dem Soll (0–1).
Die letzten vier Kritiken fließen in neue Rezepte ein. Unter 6 Punkten ohne Zuspruch wird
eine Variante zunächst nicht wiederverwendet. Frühestens nach sieben Tagen wird neu bewertet.
Neue Eingangsbereiche erhalten passende Beleuchtung, Vorplätze oder Lichtreihen statt einer
permanenten Bautreppe. Bestandsbauten werden nicht abgerissen. Bei bestätigter Bridge-Versorgung
entfällt nur die Lagerhürde für den Epochenwechsel, nicht die Anbindung oder Infrastruktur.

### Bildkritik und Design-Studio

`renderIso` (`packages/verifier/src/render.ts`) zeichnet Entwürfe (später auch gebaute Blöcke)
als PNG mit zwei Isometrien (Südwest, Nordost). `see` lässt das Bild höchstens alle 6 Minuten
(`studio:vision`) vom Free-Key-Flash-Lite-Modell beurteilen; bei 429-Sperre oder Fehler übernimmt
der Pool-Kritiker `gemini-3.6-flash`. Bilder: max. 2 PNGs à 600 KB, je 1.290 Tokens reserviert.
Die Pool-Rolle `studio` (3.1 Pro, Gemini 4 Hydrogen, 3.8 Flash; eigene Modellgrenzen) schreibt
Designskripte mit größerem Eingabefenster. Bildantworten sind untrusted Text.

### Bau-Recherche

Mit separatem `GEMINI_FREE_API_KEY` recherchiert der Bot höchstens alle 45 Minuten
(`studio:research`, nie während einer 429-Sperre, nie über den Tier‑1-Pool) per „Grounding with
Google Search“ auf `gemini-3.1-flash-lite` reihum ein Bauthema (Fassaden, Burgen, Kathedralen,
Gärten, Terraforming, Alleen, Innenräume, Dorfstraßen, Dächer, Paletten, Brücken, Häfen).
Antworten sind untrusted: striktes JSON, 3–6 Prinzipien à ≤140 Zeichen, URLs/Befehle/Koordinaten
entfernt bzw. verworfen. Die Wissensbasis liegt in `architect_meta` (`town:<scope>:knowledge`,
≤48 KiB, ≤12 Prinzipien je Thema, Dubletten verworfen, älteste zuerst gelöscht) und fließt nur als
Hinweis in Entwurfs-Prompts. `architect_knowledge` zeigt Themen und Prinzipien; die Aufrufe
erscheinen in `llm_model_gemini-3.1-flash-lite_*`.

Der Pilot startet nur `bot` über `docker-compose.chat-pilot.yml`. Er verwendet ein eigenes Compose-Projekt, ein eigenes persistentes `/data`-Volume und ein automatisch angelegtes projektlokales Netzwerk. Er bindet weder Paper-Bridge noch Redis ein, veröffentlicht keine Ports und führt keine Bauaktionen aus. Nicht das bestehende Compose-Projekt oder dessen `minecraft-internal`-Netzwerk verwenden. Der Chat hat weiterhin keine Aktions-Tools; Spielerwünsche bleiben unverbindliche Vorschläge.

Der Container hat ein schreibgeschütztes Root-Dateisystem, verwirft Linux-Capabilities, verbietet Privilegieneskalation und begrenzt Prozesse, Speicher und CPU. Nur `/data` und ein kleines temporäres `/tmp` sind schreibbar. Dies ersetzt weder Host-Firewall-Regeln noch die manuelle Prüfung des Docker-Daemons und seines Netzwerkzugriffs. Keine öffentlichen Ports öffnen. Falls der Host ausgehenden Netzwerkverkehr nicht auf die erforderlichen Minecraft-, Microsoft- und Gemini-Ziele begrenzen kann, ist das ein explizites Betreiber-Gate.

## 1. Reproduzierbarer Offline-Preflight

Im geprüften Checkout, ohne Verbindung zu Minecraft, Microsoft, Gemini oder einem Host:

```sh
npm ci --offline
npm run pilot:preflight
```

`npm ci --offline` benötigt bereits im npm-Cache vorhandene Pakete und bricht andernfalls ab; nicht auf Netzwerkzugriff ausweichen. Der Preflight führt Typecheck und bestehende Tests aus und validiert die Pilot-Compose-Konfiguration mit einem temporären, nicht gültigen Test-Key. Er prüft insbesondere Protokoll 1.21.4, Microsoft-Auth, Secret-Datei-Mount, die isolierte Bot-Service-Definition und fehlende Port-, Redis- und Bridge-Bindungen. Er startet keine Container und löscht seine temporäre Testdatei. Ein Fehlschlag ist ein No-Go, nicht manuell zu übergehen.

`.env.chat-pilot.example` und die dortigen Preis-/Budgetwerte sind ausschließlich Offline-Testwerte; der Hostname endet absichtlich auf `.invalid`. Die Datei weder als Live-Konfiguration übernehmen noch mit `up` starten. Ein erfolgreicher Offline-Preflight prüft keine Berechtigungen oder Installationen auf Hetzner.

## 2. Host-Gates und Least-Privilege-Installation

Vor Dateiübertragung, Installation oder Start muss ein Betreiber jeden Punkt auf dem Zielhost selbst prüfen und dokumentieren. Unbekannte oder nicht prüfbare Voraussetzungen bleiben **OFFEN**. Nicht automatisieren, keine Hostkontrollen umgehen.

- [ ] Der bereits vereinbarte `production`-SSH-Vertrag aus #13 ist unverändert eingerichtet: `SSH_PRIVATE_KEY` als Environment-Secret; `SSH_HOST`, `SSH_PORT`, `SSH_USER` und `SSH_KNOWN_HOSTS` als Environment-Variablen; bekannter Hostschlüssel strikt gepinnt. Keine `ssh-keyscan`-Nutzung, kein `StrictHostKeyChecking=no`, kein Root-Login und keine neuen SSH-Schlüssel oder Berechtigungen. Der Smoke-Test führt nur `id -un` aus.
- [ ] Host-OS/Architektur, freier RAM/Plattenplatz, Firewall, installierte Docker-Engine und Compose-Version, laufender Daemon sowie vorhandene Bot-/Datenpfade sind durch den Betreiber geprüft. Nicht annehmen, dass Docker, Compose oder Rootless Docker installiert bzw. verfügbar sind.
- [ ] Der Dienst läuft als dedizierter unprivilegierter Bot-Benutzer und Microsoft-Testaccount mit minimalen Rechten; kein OP, Creative, WorldEdit oder Bau-Plugin. Installation und persistente Daten gehören nicht dem Minecraft-/Proxy-Dienstkonto.
- [ ] Keine Mitgliedschaft in der `docker`-Gruppe vergeben: Docker-Zugriff kann Host-Root entsprechen. Kein pauschales `sudo`, keine breite sudoers-Regel und keine automatisierte Rechteausweitung. Rootless Docker darf nur verwendet werden, wenn der Betreiber dessen Installation, Socket, Benutzerzuordnung und Funktionsfähigkeit auf diesem Host tatsächlich geprüft hat. Ist kein bereits genehmigter, eng begrenzter Weg vorhanden, den Pilot nicht starten.
- [ ] Ein gegebenenfalls nötiger Host-Eingriff (Dienstkonto, Datenverzeichnis, Daemon-/Netzwerkkonfiguration) wird separat vom Host-Administrator genehmigt und manuell vorgenommen. Der Agenten-Workflow und der SSH-Smoke-Test führen diese Arbeiten nicht aus.
- [ ] Der Checkout ist auf einen geprüften Commit festgelegt. Es gibt kein `latest`, keine automatische Aktualisierung und keine Änderung an Velocity, Paper, ViaVersion, ViaBackwards, Redis, Website, Forwarding oder Firewall-Schutzregeln.
- [ ] Netzrichtlinie und laufende Dienste erlauben nur die für Microsoft Device Code/Login, den genehmigten Gemini-Endpunkt und die Velocity-Adresse erforderlichen Verbindungen. Redis und Paper-Bridge werden nicht konfiguriert. Wenn Trennung oder Egress nicht nachvollziehbar sind, No-Go.

Die Runtime-Dateien sind außerhalb des Git-Checkouts in einem vom Betreiber freigegebenen, nur für das Dienstkonto lesbaren Verzeichnis abzulegen. Beispielpfade sind keine Aussage über vorhandene Hetzner-Verzeichnisse:

- nicht geheime Bot-Konfiguration: geschützte Datei, z. B. `pilot.env`, Modus `0600`;
- Gemini-Key-Datei: eigener geschützter Pfad, Verzeichnis `0700`, Datei `0600`;
- Auth-Cache und SQLite: ausschließlich das dedizierte Compose-Volume unter `/data`, getrennt von anderen Anwendungen und in Backups als Zugangsdaten enthaltende Daten behandeln.

Der Compose-Secret-Mount bindet die Host-Key-Datei read-only als `/run/secrets/gemini_api_key` ein. Die App akzeptiert entweder `GEMINI_API_KEY_FILE` oder das bestehende `GEMINI_API_KEY`, aber nicht beides. Im Pilot wird ausschließlich die Dateioption verwendet; das Secret steht weder in der Compose-Umgebungsdatei noch in Prozessargumenten, Image, Git, Logs oder Artefakten. Bei einem Daemon, der den eingeschränkten Mount nicht sicher unterstützt, abbrechen und keinen Umweg über Argumente oder Logs verwenden.

## 3. Gemini-Key und Runtime-Konfiguration

Ein GitHub-Actions-Secret wird **nicht** automatisch an Hetzner übertragen. Den Test-Key nur über einen separat freigegebenen, vom Betreiber kontrollierten Provider-/Secret-Manager beziehen. Keinen Key ausgeben, in Actions-Logs kopieren, in einem Issue/PR hinterlegen oder in dieser Agentensitzung verwenden. Keine neuen SSH-Zugangsdaten anfordern.

Auf dem Zielhost im TTY des autorisierten Dienstkontos (Zielpfade zuvor durch den Betreiber freigeben):

```sh
umask 077
install -d -m 700 "$HOME/.config/festas-ai/chat-pilot/secrets"
read -r -s -p 'Gemini test key: ' GEMINI_API_KEY
printf '\n'
test -n "$GEMINI_API_KEY"
printf '%s' "$GEMINI_API_KEY" > "$HOME/.config/festas-ai/chat-pilot/secrets/gemini_api_key"
unset GEMINI_API_KEY
chmod 600 "$HOME/.config/festas-ai/chat-pilot/secrets/gemini_api_key"
```

Die Eingabe wird nicht angezeigt und der Wert wird nicht als Shell-Befehl eingegeben. Abbrechen, wenn kein geschütztes TTY oder kein unabhängig genehmigter Key-Bezug besteht. Die Datei enthält ein Secret im Ruhezustand; Host-Backup, Dateirechte und Daemon-Zugriff müssen entsprechend geschützt sein. Der Container erhält den Key nur als read-only Secret-Datei. Ein leerer oder nicht lesbarer Key blockiert den Start; nicht auf Logs/Argumente/Umgebungsvariablen ausweichen.

Die nicht geheime Runtime-Konfiguration getrennt anlegen und auf die getestete Umgebung beschränken: echter Proxy-Hostname/-Port, freigegebener dedizierter Testaccount, `MC_AUTH=microsoft`, `MC_ALLOW_OFFLINE_AUTH=false`, `MC_TARGET_SERVER=survival`, `MC_JOIN_SERVER_COMMAND=/server survival`, `MC_BOT_PROTOCOL_VERSION=1.21.4`, `AUTH_CACHE_DIR=/data/auth-cache`, `SQLITE_PATH=/data/architect.sqlite`. Compose übernimmt mit `--env-file` nur explizit erlaubte Bot- und Budgetvariablen; zusätzliche Felder in der Hostdatei, insbesondere `REDIS_URL`, Bridge-URLs oder Executor-Freigaben, werden nicht in den Container weitergegeben. Im Secret-Mount ist der Key-Pfad im Container fest auf `/run/secrets/gemini_api_key` gesetzt.

Vor dem Start:

- [ ] `MAX_DAILY_LLM_BUDGET_USD` und `MAX_DAILY_LLM_TOKENS` sind kleine, positive, für diesen Test genehmigte harte Tageslimits (UTC). Als konservativer Startvorschlag höchstens `0.25` USD und `20000` Tokens pro Tag; ein Betreiber darf niedriger ansetzen. Provider-seitiges Spending-Cap zusätzlich auf höchstens dasselbe Budget setzen.
- [ ] `GEMINI_FLASH_MODEL`, Input-/Outputpreis je Million Tokens und `LLM_PRICE_TABLE_VERSION` beziehen sich auf dieselbe, **zum Startzeitpunkt** anhand der offiziellen Google-Preisliste verifizierte Modell-/Preisrevision. Im nicht geheimen Testprotokoll Modell, Quelle, Abrufdatum, Währung und Version notieren. Beispielwerte, alter Dokumentationsstand oder unklare Preise bedeuten No-Go; keine Preise schätzen.
- [ ] `docker compose ... config --quiet` besteht mit den vorgesehenen Pfaden. Niemals den gerenderten Compose-Text veröffentlichen. Das Preflight-Skript führt nur den sicheren Offline-Test mit einer temporären Fake-Datei aus.
- [ ] Der Bot-Benutzer kann nur sein eigenes persistentes Volume beschreiben; Auth-Cache und SQLite sind persistent und gegen andere Dienste/Benutzer abgegrenzt. Der Auth-Cache enthält Microsoft-Tokens und ist wie ein Secret zu schützen.

## 4. Kontrollierter Erststart und Live-Gate

Erst nach expliziter Betreiberfreigabe auf dem Zielhost und im geprüften Release-Checkout ausführen. Die folgenden Platzhalter sind Pfade, keine zu übernehmenden Hetzner-Vorgaben:

```sh
export CHAT_PILOT_ENV_FILE=/freigegebener/pfad/pilot.env
export GEMINI_API_KEY_SOURCE="$HOME/.config/festas-ai/chat-pilot/secrets/gemini_api_key"
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml config --quiet
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml build bot
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml up -d bot
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml ps
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml logs --since=5m bot
```

Compose muss aus dem Checkout des geprüften Commits gestartet werden. Keine Konfigurationsausgabe, Auth-Codes, Keys, Tokens, private Chats oder unredigierte Logs speichern/teilen. Wenn Build, Start oder Status unerwartet ist: sofort stoppen und nicht weiterprobieren. Kein `docker compose` gegen das vorhandene Minecraft-/Redis-Projekt richten.

**Manueller Live-Test — im Offline-Preflight nicht ausgeführt:**

- [ ] Vorab Versionsstände/konfigurierte Proxy-Zieladresse dokumentieren: Velocity mit Modern Forwarding, Paper 26.2, ViaVersion und ViaBackwards. Der Betreiber prüft anhand tatsächlicher Installationen, dass 1.21.4 unterstützt wird; Versionsnummern allein sind kein Kompatibilitätsbeweis.
- [ ] Ein echter Microsoft Device-Code wird nur im offiziellen Login-Flow vom autorisierten Testaccount-Inhaber bestätigt. Code weder notieren noch fotografieren/teilen. Erfolgreicher Login muss den persistenten Auth-Cache erzeugen; keine Offline-Auth verwenden.
- [ ] Clientversion ist exakt `1.21.4`; Bot verbindet sich über Velocity und nicht direkt mit Paper. Nach Spawn wird nur `/server survival` gesendet. Eine Proxy-Systemmeldung ist ein Indiz, aber kein Survival-Nachweis.
- [ ] Betreiber bestätigt unabhängig über Serverkonsole/zugelassene Admin-Ansicht, dass der Testaccount tatsächlich auf `survival` verbunden ist. Keine fremden Spielernamen/UUIDs oder Koordinaten ins Protokoll aufnehmen.
- [ ] Während des gesamten Piloten bleiben Welt, Entities und Inventar unverändert. Chat wird nur mit dem Bot als Chat-Teilnehmer getestet; keine Bau-, Admin- oder sonstigen Aktionswünsche erteilen.
- [ ] Bot kontrolliert neu starten. Ohne erneuten Device-Code muss der persistente Auth-Cache die Verbindung ermöglichen. Routing erneut durchführen und unabhängig Survival prüfen.
- [ ] Nur mit Betreiberkoordination je einen Survival-Backend- und Velocity-Neustart testen. Reconnect muss wieder ausschließlich über Velocity erfolgen, danach Survival-Routing und unabhängige Bestätigung prüfen. Fehler, Timeout oder unbekannter Status bedeutet stoppen.
- [ ] Resourcepack-Verhalten nur beobachten und protokollieren; weder Prompts umgehen noch Proxy-/AFK-/Pack-Konfiguration ändern. Nicht unterstütztes oder unklares Verhalten bleibt ein fehlgeschlagenes/offenes Gate.

Erststatus bleibt **OFFEN / NICHT AUSGEFÜHRT**, bis alle manuellen Punkte belegt wurden. Kein Offline-Preflight, Workflow-Run oder Agententest kann die Live-Kompatibilität bescheinigen.

## 4a. Automatisierter Ablauf über GitHub Actions

Der Workflow `Chat pilot on Hetzner` (`.github/workflows/chat-pilot.yml`) automatisiert die Schritte aus Abschnitt 3 und 4 auf Wunsch des Betreibers. Er läuft nur per `workflow_dispatch` von `main`, nutzt das Environment `production` mit strikt gepinntem Hostschlüssel und meldet sich als unprivilegierter `SSH_USER` an. Aktionen:

- `preflight`: prüft ohne Änderungen, ob Docker und Compose für den Deploy-Benutzer nutzbar sind (rootless oder rootful).
- `deploy`: überträgt den geprüften Commit nach `~/festas-ai-architect/releases/<sha>`, schreibt `deploy/chat-pilot.env` nach `~/.config/festas-ai/chat-pilot/pilot.env` und das Repository-Secret `GEMINI_API_KEY` per stdin in die geschützte Key-Datei (`0600`), baut und startet nur den Pilot-Service. Weil der Container als `node` läuft (bei Rootless-Docker eine Sub-UID des Deploy-Users), legt `deploy` danach eine Laufzeitkopie `~/.config/festas-ai/chat-pilot/runtime/gemini_api_key` (`0400`) an und übergibt sie per netzwerklosem Einmal-Container (`chown` nur mit `CAP_CHOWN`) an `node`; Compose mountet ausschließlich diese Kopie.
- `status` / `stop`: zeigt Containerzustand und feste Diagnosezähler aus den letzten 24 Stunden bzw. stoppt den Bot ohne Datenverlust. Zähler für fehlende Profile, Microsoft-Authentifizierung und Netzwerkfehler zählen nur erkannte Meldungen; eine Null schließt die jeweilige Ursache nicht aus. `route_confirmed` ist kein Nachweis einer aktuellen Survival-Verbindung.

Das Repository ist öffentlich, daher veröffentlicht der Workflow niemals Roh-Logs, Device-Codes, Tokens oder Keys; der Microsoft-Login erscheint nur als Zähler. Den Device-Code liest der Betreiber im interaktiven Host-Terminal:

```sh
sudo -iu festas-ai-deploy /home/festas-ai-deploy/festas-ai-architect/current/scripts/chat-pilot-remote.sh login-code
```

Preis-/Budgetwerte stehen in `deploy/chat-pilot.env` (Gemini API Standard, geprüft am 2026-12-15; 2 USD und 2.000.000 Tokens pro Tag). Das USD-Limit ist die bindende Kostengrenze; ein Planer-Aufruf reserviert bis zu 8.700 Tokens, ein Tier-1-Poolaufruf bis zu 30.400 Tokens zu Obergrenzpreisen. Der Deploy ersetzt die früher gesetzten Werte `20000`/`200000` Tokens und `0.25` USD einmalig, andere Betreiberwerte bleiben erhalten.

Zwei Gemini-Schlüssel: `GEMINI_API_KEY_FREE` (Free Tier) bedient Chat und alle Flash-Lite-Planer-/Kritikeraufrufe; `GEMINI_API_KEY` (Tier 1, Pay-as-you-go) wird nur vom Modellpool (`ARCHITECT_MODEL_POOL=true`) genutzt: Architekt `gemini-4-hydrogen` → `gemini-3.1-pro-preview` → `gemini-3.8-flash`, Jury `gemini-4-neon`/`gemini-4-carbon`, Kritiker `gemini-3.6-flash` (auch Bildkritik-Reserve), Designer `gemini-3.8-flash`, Design-Studio `gemini-3.1-pro-preview` → `gemini-4-hydrogen` → `gemini-3.8-flash`. Planung und Hauskritik laufen zuerst über den Free-Key; Kritiker und Designer aus dem Pool springen nur bei Free-Tier-Quote oder -Fehler ein, Architekt und Jury der Burgen bleiben Tier 1. Jedes Modell hat eigene SQLite-Grenzen (Mindestabstand 5–30 Minuten, 12–48 Aufrufe pro Tag), weit unter den Tier-1-Limits; `status` zeigt `llm_pool_*`. Fehlt `GEMINI_API_KEY_FREE`, nutzt der Chat wie bisher `GEMINI_API_KEY`.

Wahrzeichen: Nach dem ersten Haus und danach alle drei Häuser plant der Architekt eine Burg (3×3 Zellen) mit dem deterministischen Experten-Generator (`packages/city-planner/src/castle.ts`); das Modell wählt nur begrenzte Parameter. Gebaut wird in Phasen (Plattform, Mauern, Türme, Bergfried, Hof, Innenausbau) ausschließlich über die Paper-Bridge; der Innenausbau des Bergfrieds bringt Thronsaal mit Festtafeln, Kronleuchtern (Kette + Laterne), Bannern und Teppichläufer, Bibliothek, Rüstkammer und Kammern samt Leiter zwischen den Geschossen. Stadtplanung: Mit Bridge-Build entwirft der Architekt zuerst einen Stadtplan (`<scope>town` in `architect_meta`, `packages/city-planner/src/town.ts`): Platz mit Dorflinde und Marktständen, organisch abknickende Hauptstraßen (Marktkreuz), Gassen entlang der Trampelpfade zu bestehenden Häusern, kleine Parks und Bauplätze, die stets zur Straße blicken; das Free-Tier-Modell vergibt Platz-, Straßen- und Viertelnamen samt Gründungslegende. Gebaut wird iterativ: zuerst der Platz, dann jeweils das nächste Straßenfeld (Pflaster/Pfad dem Gelände folgend, Rampen, Laternen, Bänke, Bäume, Blumen; `street.ts`) unmittelbar vor dem Haus, das daran entsteht; Straßenschilder tragen die Namen. Ist der Plan ausgeschöpft, wächst er um zwei Ringe. Alle sechs fertigen Werke folgt ein Stadtrundgang des Modells, der eine Gasse zur Hauptstraße aufwertet, einen Park anlegt oder ein schwaches Gebäude abträgt und neu bebaut (Abriss nur eigener, von der Bridge platzierter Blöcke, siehe `replace-own-builds`; scheitert er, wird es nach 24 Stunden erneut versucht). Auch jedes Siedlungshaus entsteht mit Bridge-Build über den Experten-Generator `house.ts` (Fachwerk/Stein/Ziegel, Vorkragung, Steildach, Veranda, Schornstein, Garten) in Phasen auf einer 19×19-Parzelle; die letzte Phase `interior` richtet jedes Geschoss zweckabhängig ein (Wohnhaus: Küche, Esstisch, Betten aus Wolle/Teppich, Bibliothek; Werkstatt: Werkbänke und Heuballen; Gemeinde: Schankraum mit Theke und langen Tafeln; Lager: Ballen), verbindet die Geschosse per Leiter und hält Tür, Fenster und Leiterschacht frei. Innenausbau setzt nie Betten, Truhen, Fässer, Schilder oder andere Container/Block-Entities; alle Materialien stehen in `INTERIOR_MATERIALS` (`@festas/city-planner`) und müssen in `build.allowed-materials` stehen; Kritikerurteile fließen als Lektionen in das nächste Hausrezept. Lernschleife: Fertige Häuser landen als Genom (`houseGenomes`) im Gedächtnis; Kritiker-Score plus Spieler-Likes sind die Fitness. Das Free-Tier-Modell bekommt die besten und schwächsten Rezepte als Beispiele; ohne Modell mutiert der Bot ein gut bewertetes Elternhaus (1–3 Merkmale). Beim Stadtrundgang (alle 4 Werke) sieht der Planer echte Scores und markiert frühe Kastenhäuser als `legacy` für Abriss und Neubau. Gelände wird organisch angeglichen: eine 4 Blöcke breite, leicht verrauschte Böschung mit Wiesenpflanzen statt Kanten; Bäume, Straßen und Nachbarbauten bleiben unberührt. Der Bot schaut beim Bauen auf jede Charge, geht bei Wartezeiten zu fehlenden Blöcken und meldet Projekt- und Phasenwechsel höchstens alle drei Minuten im Chat. Hängt eine Phase an wenigen Restblöcken (≤3 %), geht es nach 3 statt 15 Minuten weiter. `status` zeigt `architect_landmark_phase` und `architect_landmarks_built`. `status` zeigt Tagesverbrauch (`llm_today_*`) und Baufortschritt (`architect_progress`). Bei Preisänderungen Werte und `LLM_PRICE_TABLE_VERSION` gemeinsam aktualisieren. Docker-Zugriff für den Deploy-Benutzer richtet der Host-Administrator separat ein; fehlt er, bricht `preflight` mit `docker=missing` oder `docker=no-access` ab.

## 4b. Autonomer Architekt

Mit `ARCHITECT_ENABLED=true` (in `deploy/chat-pilot.env`) entwickelt der Bot nach bestätigtem Wechsel auf
Survival eigenständig eine Stadt. Vor dem Start Welt und `/data` sichern, neue Bridge mit
`action_claim` installieren und Survival neu starten. Baufreigabe und Grenzen auf beiden Seiten
abgleichen. Optional begrenzt `AI_SETTLEMENT_BOUNDS` (JSON mit `world`, `minX`, `maxX`, `minY`,
`maxY`, `minZ`, `maxZ`) die Zone weiter. Zuerst auf einer Weltkopie testen.

1. Gründung und Entwurf benötigen Gemini (`PLANNER_INTERVAL_MINUTES`, Standard 6, mindestens 5 Minuten).
   Der Bot untersucht 20×20-Zellen (`ARCHITECT_INTERVAL_MS`, Standard 90 s) und speichert eigene
   Entwürfe unter `/data/blueprints/generated/` neben der SQLite-Datenbank.
2. `RESOURCE_AUTONOMY_MODE=AUTONOMOUS_SURVIVAL` beschafft Material in reservierten Forst- und
   Steinbruchflächen. `HYBRID_DEPOT` verwendet nach dem Starterdepot Inventar und eigene Kiste.
   Verworfene, unbebaute Bauparzellen blockieren die Rohstoffsuche nicht; Claims werden weiterhin live geprüft.
   In einer aktiven Bauzelle bleiben Bau- und Wegblöcke samt Drei-Block-Saum für die Forstwirtschaft tabu.
   Eine einblockige natürliche Böschung am Stammfuß ist zulässig; sie wird nicht abgebaut. Gesetztes Nachbarlaub und Mauern schließen den Stamm weiterhin aus.
   `architect_grove_search_*` unterscheidet leere Holzsuchen von abgelehnten Kandidaten (Reservierung, Abklingzeit oder Baumform); mehrere Gründe pro Suchlauf sind möglich.
   `architect_physical_quarry-*` zeigt, ob der Steinbruch an Werkzeug, Parzellensuche oder Abbau scheitert.
   Auf unebenem Gelände sucht der Bot bei fehlender 15×15-Parzelle auch nach 7×7- und 5×5-Terrassen. Tragfähiger Untergrund, Grundstücksschutz und die einzelnen Abbauprüfungen bleiben verpflichtend.
   Neue Steinbruchparzellen werden erst nach einem erfolgreichen Zugangstest reserviert. Begonnene Terrassen bleiben gespeichert.
   Scheitert der Zugang vor dem ersten Abbau und ist der Zielblock unverändert, kann der Bot die unbenutzte Parzelle freigeben. Sie wird für fünf Minuten nicht erneut ausgewählt (`architect_quarry_released`).
   Neue Terrassen können von jeder geeigneten Ecke aus begonnen werden. Die gewählte Richtung wird zusammen mit dem Abbaufortschritt gespeichert.
   Bereits gehaltene Werkzeuge und passende Hotbar-Exemplare haben Vorrang. Statuszähler unterscheiden Ausrüstungsfehler, abgelaufene Interaktionen und nicht mehr aktive Ausführungsfenster.
   Ein laufender physischer Schritt kann seine SQLite-Ausführungssperre bis zu einem festen Höchstfenster von 120 Sekunden verlängern (`architect_physical_lease_renewed`). Ein abgelaufener Lease oder ein Verbindungswechsel beendet die Berechtigung weiterhin.
   `architect_physical_craft-*` unterscheidet Zugang, Rezept, Interaktion und bestätigte Ausgabe. Die gespeicherten Ressourcen-Zähler und Werkbank-/Lager-Flags kommen schreibgeschützt aus SQLite und enthalten keine Koordinaten.
   Sind Auftragsblöcke nach einem Rohstoffgang nicht geladen, versucht der Bot zu Fuß eine geprüfte Wegposition oder einen Geländeschritt zurück zur Baustelle (`architect_job_return_*`), ohne Blockversuche zu verbrauchen.
   Die Navigation darf trockene Stufen von höchstens zwei Blöcken hinabsteigen, ohne zu graben oder Blöcke zu setzen; `architect_job_return_path` und `..._claim` unterscheiden Rückwegfehler.
   Wenn direkte Wegpunkte nicht erreichbar sind, kann die Wegsuche den besten tatsächlich erreichbaren geladenen Zwischenstand verwenden. Vor jedem Schritt wird dessen Ziel erneut geprüft.
   Bei einem Geländehindernis sind kurze seitliche oder rückwärtige Ausweichschritte erlaubt; die letzten erfolgreich besuchten Punkte werden nicht erneut als Ausweichziele gewählt.
   Nach zwei unerreichbaren Zugriffsversuchen gibt der Bot die gespeicherte Werkbank auf und kann eine neue auf freiem, freigegebenem Gelände außerhalb der Bau- und Wegblöcke setzen. Die alte Werkbank bleibt unverändert.
3. Laufende Aufträge arbeiten ungefähr alle neun Sekunden weiter. `architect_physical_*`
   zählt fehlgeschlagene Versuche nach Ausführungsphase und Fehlerklasse. `architect_progress`
   zählt die aktuell geladenen Blöcke, die mit dem Bauplan übereinstimmen.
   `architect_harvest_*` zählt bei erfolgloser Holzsuche höchstens einmal je Fehlerklasse und
   Versuch: `claim` (Freigabe nicht verfügbar), `path` (Standplatz/Pfad), `sight` (Sichtlinie),
   `dig` (Abbau/Readback) und `other`. Die Diagnose enthält weder Positionen noch Rohfehler.
   Die Baumprüfung ist eine Heuristik und belegt nicht die Herkunft einzelner Stämme;
   persistent gesetztes Laub wird abgelehnt, aber natürlich aussehende Spielerbauten sind
   nicht zuverlässig erkennbar. Diese Einschränkung verhindert eine vollständige Live-Abnahme.
   Naher natürlicher Bewuchs wird bei freier Sichtlinie und aktueller Claim-Freigabe zuerst entfernt.
   Dauerhaft gesetztes Laub bleibt unangetastet.
   Beim Holzabbau prüft der Bot erreichbare Blockflächen, statt allein auf freie Sicht zum Mittelpunkt zu vertrauen.
   Versperrt natürliches Laub derselben Baumart in der Forstparzelle die Sicht, darf er pro Schritt genau dieses Hindernis entfernen.
   Von weiter weg geht er zuerst zu einem freigegebenen Standplatz in Reichweite, bevor er das Hindernis bestimmt.
   Nach gescheitertem oder unterbrochenem Zugang versucht er andere Stämme; der betreffende Stamm bleibt fünf Minuten zurückgestellt.
   Freie, gestützte Baupositionen haben Vorrang vor blockierten Stellen; vorhandenes Material vor neuer Beschaffung.
   Scheitert die Beschaffung, werden andere benötigte Materialien zuerst versucht, ohne den Bauplan auszutauschen.
   `architect_material_retry_*` zählt solche Beschaffungsfehler je verifiziertem Blocknamen.
   Sind alle offenen Blöcke ungestützt, startet sofort die Ist-Welt-Nachkontrolle für begrenzte Reparaturen.
   Die Werkbank darf auf geeignetem Waldboden stehen; die Lagerkiste wartet auf einen tatsächlich gebauten Depotboden.
   Nach einer unterbrochenen Forstpflege setzt der Bot den Bau fort und versucht die Pflege später erneut.
   Beim Starterdepot versucht er höchstens drei Anläufe über begehbare Stellen der geplanten Straße.

`ARCHITECT_FRONTIER=true` vergrößert den Horizont auf die aktuelle Paper-WorldBorder, sofern
keine engeren `AI_SETTLEMENT_BOUNDS` gesetzt sind. Paper schützt mindestens 256 Blöcke um den Spawn.
Ohne verlässliche Freigabe bleiben Weltänderungen gesperrt. Die Routing-Schleife wiederholt den
Serverwechsel nach Lobby-Rückfall; der nächste Schritt liest Job und Live-Blöcke erneut.
Nach erfolgreicher CI auf `main` ersetzt das Deployment den bisherigen Bot im selben Compose-Projekt.
Bestehende Werte in `pilot.env` haben Vorrang. Der Server-Workflow übernimmt die Bridge separat.

Nur Zellen im Umkreis `ARCHITECT_MAX_RADIUS_CELLS` um den Bot werden bearbeitet (geladene Chunks).
Redis-Zugang: Bot-ACL-User `ai_bot`, Passwort aus dem Repository-Secret `AI_BOT_REDIS_PASSWORD`
als Secret-Datei. `/architect pause` sperrt neue Aktionsfreigaben. Bei Bedarf Bot stoppen.
`/architect undo <jobId>` gilt nur für Bridge-Bauten, nicht für physische Spieleraktionen.

## 5. Stop, Daten und Rollback

Im Survival-Modus hält der Pilot im Wasser die Sprungtaste zum Auftauchen (`pilot_swims`).
Er sucht kein Ufer und verändert keine Blöcke. Bei Tod trennt er die Verbindung ohne
automatischen Respawn oder Reconnect (`pilot_deaths`). Vor erneutem Start den Spawn und
den UUID-gebundenen Schadensschutz auf Survival prüfen.

Bei jedem unerwarteten Verhalten, fehlender Bestätigung, Budget-/Preisproblem, Log-Leck oder Host-Unsicherheit:

```sh
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml stop bot
docker compose --env-file "$CHAT_PILOT_ENV_FILE" -p festas-chat-pilot -f docker-compose.chat-pilot.yml ps
```

`stop` beendet nur den Pilot-Service. Kein `down --volumes`, kein Löschen oder Zurücksetzen der Daten als erste Reaktion. Betreiber sichert SQLite und Auth-Cache nur im gestoppten Zustand über den auf dem Host tatsächlich verfügbaren und genehmigten verschlüsselten Backup-Weg. Compose-/Docker-Volume-Standorte nicht erraten; `docker volume inspect` allein ist kein Backup. Backup und Auth-Cache nicht in Git, Tickets oder Build-Artefakte kopieren.

Für Code-Rollback: Bot stoppen, Commit/Build-Hash und Datenstand notieren, auf den vorher freigegebenen unveränderlichen Commit wechseln und nur das Pilot-Image neu bauen/starten. Auth-/SQLite-Volume erhalten. Keine SQLite-Rücksetzung auf ältere Version ohne geprüfte Schema-Kompatibilität; Restore zuerst isoliert testen. Wenn die Auth-Datei/der Key kompromittiert sein könnte, Dienst stoppen und Provider-/Microsoft-Session nach Betreiberprozess widerrufen/rotieren; nicht im Log analysieren.

Nach Abschluss Service stoppen. Betreiber widerruft den temporären Gemini-Test-Key und Microsoft-Testaccount-Session nach dem eigenen Prozess und entscheidet über sichere Löschung oder Aufbewahrung des sensitiven Auth-Caches/Backups. Kein Produktions-Rollback oder Minecraft-Konfigurations-Rollback durchführen.

Ergebnisprotokoll enthält nur geprüften Commit, nicht geheime Versions-/Preisquellen und Limits, Zeitpunkt, erfolgreiche/fehlgeschlagene Checklistenpunkte sowie unabhängige Survival- und Restart-Ergebnisse. Gesamtstatus `BESTANDEN` nur bei vollständigem Live-Nachweis; fehlender Zugang bleibt `OFFEN / NICHT AUSGEFÜHRT`.

### Geschichten, große Wahrzeichen, Einrichtung und Chat

- **Chat:** Der Bot spricht über die Bridge-Operationen `say`/`whisper` serverseitig (Paper erzwingt Secure Chat; hinter ViaBackwards fehlt der Chat-Schlüssel). Nur Klartext, keine Befehle, Farbcodes oder Links; 1,5 s Mindestabstand.
- **Geschichten (`story.ts`):** Der Stadtplaner erfindet pro Ort eine Geschichte mit 3–6 Kapiteln (Wohnhaus, Werkstatt, Halle, Lager, Garten, Dom, Burg) und baut sie in Reihenfolge bis zum Ende; erst dann folgt die nächste. Meta-Schlüssel `<scope>arc`, `<scope>arcsTold`, `<scope>landmarkWant`.
- **Wahrzeichen:** Nach jeweils zwei Häusern (oder wenn ein Kapitel es verlangt) ein großes Werk auf 3×3 Zellen: Burg, Dom (`cathedral.ts`, bis 63 Blöcke hoch, Buntglas) oder Garten (`garden.ts`, Parterre/Landschaftsgarten bis 59×59). Ohne Kapitelvorgabe kommt die seltenste Art zuerst. Die Jury bewertet alle drei Arten.
- **Einrichtung (`interior.ts`):** Häuser und Burgen werden je Zweck möbliert (Küche, Tafel, Bibliothek, Werkstatt, Schankraum); nur speicherfreie Blöcke, Werkbänke sind in der Bridge als Möbel erlaubt, Redstone bleibt verboten.
- **Lernen:** Alle 45 Minuten recherchiert der Free-Key mit Google-Suche Bau-Praktiken zu einem rotierenden Thema; die Wissensbasis (`<scope>knowledge`) fließt in Haus-, Stadt-, Geschichten- und Wahrzeichen-Entwürfe.
- **Wachstum:** Der Stadtplan wächst ringweise bis Radius 12; danach gründet der Bot eine Schwesterstadt jenseits des Rands.

### Eigenes Design-Studio

Der Bot entwirft eigene Gebäude in der Bausprache **DesignScript** (`packages/city-planner/src/design*.ts`: Baukörper, Dachformen, Fassaden, Anbauten, eigene Motive, Einrichtung, Außenanlagen). Ablauf im Hintergrund, ohne das Bauen anzuhalten:

1. **Auftrag:** das aktuelle Kapitel der Stadtgeschichte, sonst ein freier Entwurf (abwechselnd Häuser und alle drei Aufträge ein großes Wahrzeichen).
2. **Entwurf:** Tier-1-Rolle `studio` (3.1 Pro → 4 Hydrogen → 3.8 Flash) mit Sprache, Stadtkontext, Web-Wissen, Bibliothekslektionen und eigenen Motiven.
3. **Ansehen:** Kompilieren, isometrisch rendern (`renderIso`), Bildkritik über den Free-Key (Fallback Tier-1-`critic`).
4. **Überarbeiten** bis 8/10 oder 4 Runden; gebaut wird ab 6/10 über die normale Phasen-Pipeline (`kind: "design"`).
5. **Nachkontrolle:** Die echten Blöcke werden gerendert und bewertet; Skript, Urteil und Motive landen in der Entwurfsbibliothek (`<scope>designLibrary`), schwache Bauten kann der Stadtrundgang abreißen.

Story-Kapitel warten auf ihren Studio-Entwurf (höchstens 3 Stunden), dazwischen wachsen Straßen und Generatorhäuser weiter. `status` zeigt `architect_studio`, `architect_studio_*` und `architect_design_library`. Ungültige Einzeldetails eines langen Entwurfs (Feld, Feature, Palettenfarbe) werden verworfen statt des ganzen Entwurfs. Modell-/Parsefehler verbrauchen keine Iteration und erscheinen als `architect_studio_draft-failed-<kategorie>` (z. B. `schema`, `timeout`, `http-404`); nach 6 Fehlschlägen ohne Entwurf wird der Auftrag verworfen (`abandoned`) und neu vergeben.
