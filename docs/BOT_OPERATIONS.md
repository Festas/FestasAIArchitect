# Bot-Betriebs- und Integrationstest-Runbook

## Status und Geltungsbereich

Dieses Runbook ist für einen **dedizierten Testaccount** auf einer isolierten Testinstanz bestimmt. Es aktiviert keinen Deploy-Job und erlaubt weder Bauaktionen noch Änderungen an Proxy-, AFK- oder Resourcepack-Bypässen. Der Bot muss regulär über Velocity verbinden; direkter Backend-Zugriff und Offline-Auth sind für den Live-Test verboten.

**Live-Gate: OFFEN / NICHT AUSGEFÜHRT.** In diesem Repository-Lauf liegen keine Zugangsdaten und kein Zugriff auf den tatsächlichen Velocity-/Paper-Server vor. Die Tests mit Fakes belegen nur das lokale Verhalten; sie sind kein Nachweis für Microsoft-Login, ViaVersion/ViaBackwards-Kompatibilität, Resourcepack-Verhalten oder Survival-Routing. Ein Betreiber muss die ausgefüllte Checkliste und nicht geheime Versions-/Ergebnisdaten anhängen, bevor Betriebsbereitschaft behauptet wird.

Für das **separate Produktivsystem** gilt [Betrieb auf Hetzner](CHAT_PILOT_RUNBOOK.md).
Trotz des historischen Namens `chat-pilot` führt dieser Dienst echte Siedlungsaufträge aus.
Er verwendet `settlement_work`, die bestätigte Blockmaske und die Live-Rücklesung, nicht
die isolierten Testjobs unten. Nach einem Verbindungsverlust zuerst den Release- und
Containerstatus sowie `bot_in_survival` und die geladene JAR prüfen. Keine Testaufträge
gegen die produktive Datenbank einspielen und keine offenen Chargen von Hand wiederholen.

## Meilenstein 5: Planner-Live-Gate

**OFFEN / NICHT AUSGEFÜHRT.** Die isolierten Tests ersetzen keinen Test mit einem ausdrücklich genehmigten Budget und einer freigegebenen Testwelt. Vor einer späteren Aktivierung müssen Betreiber Preise und Provider-Spending-Cap prüfen, ein kleines Tages- und Tokenbudget festlegen und den Test auf der oben beschriebenen Velocity-/Paper-Umgebung durchführen. Dabei sind Claims, ablaufende Freigaben, Budgetende, bestätigte Ergebnisse und Neustart-/Konfliktfälle zu prüfen; unklare Schutz- oder Snapshotdaten bedeuten Stopp. Ergebnisse und Versionen ohne Zugangsdaten oder private Koordinaten dokumentieren. Eine produktive Aktivierung oder ein automatischer Bauauftrag ist damit nicht freigegeben.

Der Bot meldet eine passende Velocity-Systemnachricht als Routing-Bestätigung. Diese Nachricht ist kein kryptografischer oder unabhängiger Nachweis des Backends: Survival-Zugehörigkeit muss zusätzlich serverseitig oder durch den Testoperator verifiziert werden.

## Meilenstein 3: Executor-Live-Gate

Der Executor ist nur als injizierbare Test-API implementiert. Er ist nicht mit `startBotClient`, Chat, LLM-Ausgaben, Compose-`bot` oder einer produktiven Queue verbunden. Die Fake-World-Tests sind kein Integrationsnachweis; eine Produktionsaktivierung ist weder enthalten noch freigegeben.

**Executor-Live-Gate: OFFEN / NICHT AUSGEFÜHRT.** Für diesen Checkout fehlen Zugang und ausdrückliche Freigabe einer isolierten Testwelt. Vor einem späteren manuellen Integrationstest müssen alle folgenden Punkte erfüllt sein:

- [ ] Betreiber gibt eine wegwerfbare isolierte Testwelt und genau einen `HYBRID_DEPOT`-Auftrag ausdrücklich frei. Job-ID und Plan-Hash werden außerhalb von Chat/LLM in eine vertrauenswürdige Test-`TestApprovalPolicy` aufgenommen; Freigabe ist maximal 15 Minuten gültig.
- [ ] Dedizierter Microsoft-Testaccount über echten Velocity-Proxy mit Modern Forwarding; serverseitig unabhängig bestätigt **kein OP, kein Creative, kein WorldEdit**. Niemals Offline-Auth oder direkten Backend-Zugang verwenden.
- [ ] Tatsächliche Paper-26.2-, ViaVersion- und ViaBackwards-Versionen sowie die serverseitige Bounds-/Claim-Policy prüfen. Alle notwendigen Schutzadapter müssen für den Testaccount `allowed` liefern; unbekannt, stale, unloaded oder inkompatibel bedeutet Stopp.
- [ ] Nur freigegebene Depotpositionen und exakt deklarierte Materialien verwenden. Ein kleiner, ungefährlicher Testjob muss reale Pathfinder-Bewegung, physische Kistenentnahme, Blockbestätigung, Gerüstabbau und einen kontrollierten Stop/Neustart ohne wiederholte Aktion nachweisen. Eine abgelaufene Freigabe erfordert erneute explizite Freigabe desselben Plan-Hashes; Konflikte erfordern einen neuen Plan. Keine Chat-/LLM-Anweisung darf einen Auftrag auslösen.
- [ ] Weltzustand vor/nach dem Test und Game-Mode serverseitig prüfen. Bei Konflikt, Claimänderung, Lease-Verlust, Stuck-Detection oder unbestätigter Aktion pausieren und manuell untersuchen; keine Aktion blind wiederholen.
- [ ] Ergebnis mit nicht geheimen Versions- und Statusdaten dokumentieren. Ohne echten Test bleibt das Gate offen und es darf keine Live-Kompatibilität oder Betriebsbereitschaft behauptet werden.

## Eingaben und sichere Vorbereitung

Vor jedem Test alle Werte protokollieren, aber **keine Secrets oder Auth-Tokens**:

| Eingabe | Erforderlicher Testwert / Prüfung |
|---|---|
| Minecraft-Ziel | Eigener Test-Hostname und Proxy-Port; Verbindung ausschließlich zu Velocity |
| Account | Dedizierter Microsoft-Testaccount, minimale Rechte, nicht OP, kein Creative, kein WorldEdit |
| Auth- und Protokollmodus | `MC_AUTH=microsoft`, `MC_ALLOW_OFFLINE_AUTH=false`, `MC_BOT_PROTOCOL_VERSION=1.21.4` |
| Routing | `MC_TARGET_SERVER=survival`, `MC_JOIN_SERVER_COMMAND=/server survival`; der konfigurierte Proxy erlaubt diesen Befehl |
| Testserver | Tatsächliche Velocity-, Paper- (26.2), ViaVersion- und ViaBackwards-Versionen sowie Installations-/Konfigurationsprüfung |
| Auth-Cache | Persistentes `/data/auth-cache`-Volume; nur Bot-Servicekonto, restriktive Rechte; Device-Code nur einmal lokal bestätigen |
| LLM-Kosten | Für diesen Test `GEMINI_API_KEY` nicht setzen. `MAX_DAILY_LLM_BUDGET_USD` und `MAX_DAILY_LLM_TOKENS` trotzdem niedrig und positiv festlegen (Runbook-Vorschlag: `0.25` USD und `20000` Tokens pro UTC-Tag). Provider-Ausgaben sind dadurch nicht aktiv. |
| Preistabelle | `LLM_PRICE_TABLE_VERSION` muss eine Betreiberkennung mit Datum/Quelle enthalten. Beide Gemini-Preise je Million Tokens vor dem Start anhand der dann aktuellen offiziellen Modellpreisliste prüfen und protokollieren. Beispielwerte in `.env.example` sind **nicht** verifiziert. Provider-seitiges Spending-Cap höchstens auf dasselbe Testbudget setzen, falls ein Key später ausdrücklich freigegeben wird. |
| Datenspeicher | `/data` als persistentes Volume; Backup-Ziel vorab als zugriffsbeschränkt und verschlüsselt verifizieren. |

`MC_HOST`, `MC_PORT`, `MC_BOT_USERNAME`, `AUTH_CACHE_DIR`, `SQLITE_PATH`, `MAX_DAILY_LLM_BUDGET_USD`, `MAX_DAILY_LLM_TOKENS`, `LLM_PRICE_TABLE_VERSION`, `GEMINI_FLASH_INPUT_USD_PER_MILLION` und `GEMINI_FLASH_OUTPUT_USD_PER_MILLION` müssen explizit geprüft werden. `MC_BOT_PROTOCOL_VERSION` darf für diesen Test nicht auf 26.2 gesetzt oder automatisch ermittelt werden. Secrets gehören ausschließlich in den freigegebenen Secret-Mechanismus bzw. die lokale, nicht eingecheckte `.env`; keine Secrets, Forwarding-Secret, Device-Codes oder vollständigen Auth-Logs in Tickets/Artefakte kopieren.

Vor dem Start:

- [ ] Testwelt und Testaccount freigegeben; Bounds/Claims und Serverregeln sind bekannt.
- [ ] ViaVersion **und** ViaBackwards sind installiert; ihre tatsächlichen Versionen und die Unterstützung der Kombination Client 1.21.4 ↔ Paper 26.2 anhand der Projekt-Kompatibilitätsangaben geprüft und notiert. Nicht aus Versionsnummern ableiten.
- [ ] Velocity Modern Forwarding ist für Proxy und Backend konsistent eingerichtet. Forwarding-Secret verbleibt im Infrastruktur-Secret-Store.
- [ ] Keine direkten Backend-Ports, globalen Proxy-/AFK-/Resourcepack-Bypässe oder Teständerungen an den Schutzmechanismen.
- [ ] Die Testwelt ist frei von Bauaufträgen; Chat bleibt toolfrei. Keine Welt-, Entity- oder Inventaränderungen durch den Bot erwarten oder erlauben.
- [ ] Preisquelle, Abrufdatum, Modell, Input-/Outputpreis, Preiskennung und beide Tagesbudgets sind im Testprotokoll festgehalten. Bei nicht verifizierten Preisen nicht starten.
- [ ] `.env` ist lokal und nicht eingecheckt; `git status --short` enthält sie nicht.
- [ ] Vorhandener `/data`-Stand wurde nach dem untenstehenden Backup-Ablauf gesichert oder es handelt sich um einen leeren, isolierten Teststand.

## Start und Routing-Test

Im freigegebenen Checkout mit Node.js 22+:

```sh
npm ci
npm run check
npm test
docker compose --profile bot config --quiet
docker compose --profile bot up -d --build bot
docker compose --profile bot ps
docker compose --profile bot logs --since=5m bot
```

`.env`-Inhalte niemals mit `docker compose config` oder Logs teilen; vor dem Teilen jede mögliche Secret-Ausgabe lokal redigieren. Beim ersten Microsoft-Login den angezeigten Device-Code nur direkt im vorgesehenen Microsoft-Flow bestätigen; nicht protokollieren oder weitergeben. Bei Auth-Fehler, falscher Protokollversion, fehlender Via-Komponente, ungeprüftem Preis oder unerwartetem Restart sofort stoppen.

- [ ] In der Lobby mit Microsoft-Account verbunden; Protokollversion ist exakt 1.21.4.
- [ ] Nach Spawn wird ausschließlich der konfigurierte Befehl `/server survival` gesendet.
- [ ] Eine passende Proxy-Systemmeldung nennt exakt `survival`; eine Chatnachricht oder Meldung zu einem anderen Server gilt nicht als Bestätigung.
- [ ] Zusätzlich unabhängig bestätigt, dass der Account auf dem Survival-Backend online ist (Serverkonsole/Betreiberprüfung). Die Bot-Logzeile allein genügt nicht.
- [ ] `docker compose --profile bot restart bot` ausführen; der persistente Auth-Cache ermöglicht erneute Verbindung ohne Device-Code-Flow. Nach Spawn erneut Systembestätigung und Survival-Backend-Zugehörigkeit prüfen.
- [ ] Kein OP/Creative/WorldEdit; Inventar, Blöcke und Entities bleiben unverändert.

## Resourcepack, Neustarts und Wiederverbindung

Das Testprotokoll enthält Pack-Hash/Version oder eine nicht geheime Kennung sowie das konfigurierte Verhalten (optional/erforderlich). Den Prompt im Client nach der bestehenden Serverrichtlinie behandeln und Akzeptanz/Ablehnung sowie Ergebnis protokollieren. Bei erforderlichem Pack darf Ablehnung nicht durch einen Bypass übersprungen werden. Keine globalen Einstellungen ändern, um Pack-Prompts zu unterdrücken. Nicht unterstützte oder unklare Pack-Übersetzung ist ein fehlgeschlagener Test, kein Anlass für einen Bypass.

- [ ] Optionales oder erforderliches Pack erscheint gemäß der tatsächlichen Serverrichtlinie; Annahme bzw. erlaubte Ablehnung wird korrekt behandelt.
- [ ] Während des Tests den Survival-Backend-Neustart mit dem Betreiber koordinieren. Der Bot verliert die Verbindung, verbindet sich wieder über Velocity und landet erneut nach bestätigtem Routing in Survival.
- [ ] Separat den Velocity-Neustart koordinieren. Der Bot verbindet sich nach dem Proxy-Neustart erneut über den Proxy und routet wieder nach Survival.
- [ ] Verzögerung, Reconnect-Anzahl, beobachtete Proxy-/Paper-Versionen, Pack-Ergebnis und Survival-Bestätigung protokollieren. Wiederholte Fehlversuche, Route-Timeout oder unbekannter Status bedeuten Stopp und Diagnose, nicht manuelle Bypässe.
- [ ] Während beider Neustarts kontrollieren, dass keine Chat-Anweisung Tools/Befehle auslöst und keinerlei Welt-, Entity- oder Inventaränderung erfolgt.

## Health, Stop, Backup und Rollback

Es existiert derzeit kein Docker-Healthcheck, der eine Survival-Verbindung beweist. `docker compose ps` zeigt nur den Containerzustand. Betriebliche Bereitschaft ist erst belegt, wenn Laufzeitstatus, Routing-Meldung **und** unabhängige Survival-Backend-Prüfung zusammenpassen.

- [ ] Health beobachten: `docker compose --profile bot ps` und `docker compose --profile bot logs --since=10m bot`; nur Status und redigierte Fehler notieren. Keine Device-Codes, Tokens, private Chats oder Credentials speichern.
- [ ] Geordnet stoppen: `docker compose --profile bot stop bot`. Der Prozess erhält SIGTERM und schließt SQLite.
- [ ] Vor Updates/Rollback das gesamte `/data`-Volume (SQLite und Auth-Cache) nur in ein zugriffsbeschränktes, verschlüsseltes Backup-Ziel kopieren. Der Auth-Cache enthält Zugangstokens und ist wie ein Secret zu behandeln:

```sh
docker compose --profile bot stop bot
CID="$(docker compose --profile bot ps -aq bot)"
test -n "$CID"
: "${BACKUP_DIR:?BACKUP_DIR muss auf ein geprüftes verschlüsseltes Ziel zeigen}"
install -d -m 700 "$BACKUP_DIR"
umask 077
docker cp "$CID:/data/." "$BACKUP_DIR/"
```

Backup nicht in Git, Tickets oder unverschlüsselte Artefakte legen. Backupdatum, Zielkennung und Erfolg festhalten; Restore vor Verwendung in einer isolierten Testumgebung prüfen. Wenn Auth-Cache-Backup nicht sicher möglich ist, Cache nicht exportieren: nach Rollback kontrolliert neu authentifizieren statt Tokens ungeschützt zu kopieren.

- [ ] Neustart nach geordnetem Stop: `docker compose --profile bot up -d --build bot`; danach Health- und Survival-Prüfung wiederholen.
- [ ] Rollback nur im isolierten Testsystem auf den zuvor freigegebenen Commit/Build durchführen, niemals auf ein unbestimmtes `latest`. Vorher stoppen und Backup sichern. Bekannte kompatible Bot-Version wiederherstellen und erneut mit demselben Testaccount und Protokoll 1.21.4 prüfen.
- [ ] Für einen Code-Rollback den vorher freigegebenen Commit im isolierten Test-Checkout auschecken und den Bot neu bauen/starten. SQLite nicht zurückrollen, solange die Kompatibilität der Datenbankversion nicht geprüft ist; einen Daten-Restore nur gestoppt und zunächst in einer isolierten Testumgebung durchführen.
- [ ] Datenbank nicht blind auf einen älteren Stand zurücksetzen; das könnte Kostenledger oder Auth-Zustand verlieren. Bei Fehler zuerst pausieren, Logs redigieren und Zustand sichern. Keine Produktionsbereitstellung; der Deploy-Job bleibt deaktiviert.
- [ ] Nach dem Test Bot stoppen, Testaccount-Session/Auth-Cache nach Betreiberprozess widerrufen oder sicher löschen und das Testbudget zurücksetzen. Zugangsdaten gemäß Secret-Rotationsprozess behandeln.

## Ergebnisprotokoll (ohne Geheimnisse)

Erfassen: UTC-Datum/Zeit, geprüfter Commit, Hostalias (keine Zugangsdaten), Versionen von Velocity/Paper/ViaVersion/ViaBackwards, bestätigte Modern-Forwarding-Konfiguration, Bot-Protokoll 1.21.4, Preistabellenkennung/Quelle/Abrufdatum und Budgetlimits, Container- und Route-Ergebnis, unabhängige Survival-Prüfung, Pack-Ergebnis, Proxy- und Backend-Neustart-Ergebnis, Reconnect-Zeiten, Fehler und Rollback-/Backup-Prüfung. Niemals Spielernamen/UUIDs anderer Spieler, Koordinaten, Secrets, Tokens oder private Chats aufnehmen.

Gesamtstatus nur `BESTANDEN`, wenn alle Pflichtschritte erfolgreich und nachvollziehbar sind. Fehlender Zugang oder ungeprüfte Version/Pack-/Routing-Information bleibt `OFFEN / NICHT AUSGEFÜHRT`, nicht bestanden und nicht als Kompatibilitätsnachweis zu veröffentlichen.

## Paper-Bridge: Lands-/WorldGuard-Claims

Lokale Regressionstests aus dem Plugin-Verzeichnis:

```sh
cd plugins/paper-ai-bridge
gradle check
```

Diese Tests prüfen die kombinierte Policy mit Fakes, nicht die Fremd-APIs. Vor einer Bridge-Freigabe muss der Betreiber auf einer isolierten Paper-26.2-Testinstanz die **tatsächlich installierten** Paper-, Lands- und WorldGuard-Versionen protokollieren und ihre API-Kompatibilität prüfen. Keine Version aus Beispielkonfigurationen oder Versionsnummern ableiten. Für jede tatsächlich installierte Version muss ein version-geprüfter Service-Provider bereitstehen; ohne ihn bleibt der Status `unknown`. `claimProtection.bot-uuid` muss die UUID des dedizierten, minimal berechtigten Testbots enthalten. Nicht setzen oder ändern, um eine Prüfung zu umgehen.

- [ ] Ohne Lands-/WorldGuard-Adapter, bei deaktiviertem Plugin und bei nicht unterstützter Version liefert die Bridge niemals `allowed`.
- [ ] Lands allein und WorldGuard allein: erlaubte und verbotene Testpositionen stimmen für die Bot-UUID mit der jeweiligen Plugin-API überein.
- [ ] Beide installiert: erlauben beide → `allowed`; bei vollständigen Prüfungen verweigert eines → `protected`; jede fehlende/inkonsistente/unbestimmte Prüfung → `unknown` (auch wenn das andere System verweigert).
- [ ] Während einer Aufnahme Claim-Regeln ändern und verifizieren, dass ein Revisionswechsel die Aufnahme ungültig macht.
- [ ] Bridge, Lands und WorldGuard in unterschiedlichen Ladefolgen sowie nach Paper-Neustart testen; vor vollständiger Adapterregistrierung darf keine Freigabe entstehen.
- [ ] Nur Snapshot-/Claim-Leseanfragen verwenden. Welt, Claims, Inventare und Entities bleiben unverändert; keine Aktivierung oder produktive Weltänderung.

Da dieser Checkout keinen Zugriff auf den Zielhost oder dessen installierte Plugin-Versionen hat, bleibt das reale Integrations- und Versions-Gate **OFFEN / NICHT AUSGEFÜHRT**. Fakes und Gradle-Tests ersetzen diesen Nachweis nicht.
