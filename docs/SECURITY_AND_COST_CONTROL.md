# Sicherheit und Kostenkontrolle

Dies sind verbindliche Anforderungen für Folgearbeiten, keine Behauptung über bereits existierende Kontrollen. Bis zu deren Implementierung darf das Scaffold nicht produktiv eingesetzt werden.

Meilenstein 1 implementiert ausschließlich die folgenden Teilkontrollen: Microsoft-Auth ist Standard, Offline-Auth braucht ein explizites Dev-Flag, Mineflayer-Version ist gepinnt, Reconnect ist begrenzt exponentiell mit Jitter, Chat-Ausgaben werden zu einer kontrollzeichenfreien Einzelzeile ohne führende Slash-Prefixe und mit gefilterten Koordinatentripeln begrenzt, und Chat-Aufrufe haben Spieler-/Global-Limits sowie atomare SQLite-Budgetreservierungen. Der System-1-Provider-Vertrag besitzt keine Tool-/Funktionsfelder; Bauwünsche landen nur als Datensätze in `player_suggestions`.

Meilenstein 2 ergänzt Read-Only-Chunk-Snapshots, serverseitiges Bounds-/Größenlimit, TPS-Schwelle, begrenzte Chunk-Batches, Request-Rate-Limit und Redis-Timeout/TTL. Der additive Bridge-Bauschreibpfad ist standardmäßig deaktiviert und darf nur mit Verifier-Freigabe, separater `architect.zone`, Allowlist, vollständiger Claims-Prüfung, persistentem Undo-Journal und administrativem Not-Aus genutzt werden. Claim-Adapter müssen pro System Vertrag v2 und die tatsächliche installierte Plugin-Version ausdrücklich unterstützen. Bei fehlendem, deaktiviertem, mehrdeutigem oder ungeprüftem Adapter wird `unknown` geliefert; Lands und WorldGuard werden kombiniert, und kein einzelner Adapter belegt die Abdeckung des anderen. Es liegen keine Versionsdaten des Hosts vor, deshalb sind echte Lands-/WorldGuard-/Paper-26.2-Integrationstests samt Lifecycle-/Neustart-, Undo- und Konfliktprüfung ein offenes Freigabe-Gate. Keine produktive Aktivierung ohne diese Prüfung.

Meilenstein 3a prüft Blueprint-Daten offline mit begrenzter NBT-Eingabe, Java-1.21.4-Registry und einer Verbotsliste, die auch vor und nach Blockersetzungen greift. Schilder liefern nur bekannte Markertypen, keine Befehle; BlockEntity- und Entity-Daten werden nicht übernommen. Die Prüfungen ersetzen weder Claim- noch Live-Welt- oder Ausführungskontrollen.

## Trust Boundaries und Prompt Injection

- Spielerchat, Bücher, Schilder, LLM-Ausgaben, Vorlagenmetadaten und gespeicherte Erinnerungen sind Daten, niemals Systemanweisungen. Eingaben vor Verarbeitung längenbegrenzen, rate-limitieren und im Prompt klar als untrusted abgrenzen. Trennung allein ist keine Sicherheitskontrolle.
- System-1-Chat erhält nur freigegebene Projektzusammenfassung und minimierte, spielergebundene Gesprächserinnerung; keine Secrets, fremden Koordinaten, Claims oder fremde Konversationen. Tool-Schema ist leer, keine Weiterleitung von Befehlen an Minecraft. Ausgaben und Logs filtern; Speicherung zeitlich begrenzen und Löschung ermöglichen.
- Ein Wunsch wird höchstens als `player_suggestions`-Datensatz markiert und vom Planner als unverbindliche Eingabe behandelt. Keine Chat-Anweisung kann Bounds, Geschwindigkeit, Schutz, Regeln oder Budget ändern. System-2-Resultate per Schema/Whitelist prüfen und deterministisch unabhängig validieren.
- Jede Aktion, einschließlich Abbau, temporärer Gerüste, Reparatur und Weg, braucht aktuellen zulässigen Welt-/Block-/Claim-Zustand und Bounds. Verbote für TNT, Lava, Feuerzeug, Endkristalle und Command-Blöcke gelten für Items **und** Blockzustände, Varianten und alle erzeugten Operationen; zentrale versionierte Allowlist ist vorzuziehen. Fehlende Daten, unbekannte Blöcke/Claims, Schutzadapterfehler, widersprüchlicher Weltzustand oder Timeout: pausieren, nicht schätzen.
- Nicht aufgrund von Chat/LLM arbitrary Commands, Shell, URLs, Template-Pfade oder Redis-Keys ausführen. Pfade auf registrierte Templates begrenzen, Screenshots nur an den konfigurierten Provider senden, keine zufälligen Spieler/privaten Inhalte erfassen.

## Identität und Netzwerk

Dedizierter Microsoft-authentifizierter Minecraft-Account mit minimalen Rechten; nie OP, kein Creative, kein WorldEdit. Auth-Tokens nur im geschützten persistenten Volume, Dateirechte auf nichtprivilegierten Service-Account beschränken, Rotation/Widerruf vorsehen, niemals im Image, Git, Logs oder Status-Feed. Velocity Modern Forwarding muss auf Proxy und Backends korrekt und konsistent konfiguriert sein; Backend-Zugriff mittels Host-Firewall und privatem Netz nur für Proxy erlauben. Forwarding-Secret ausschließlich im Infrastruktur-Secret-Store, nie im Bot. Nicht durch Offline-Mode/umgangenen Proxy testen.

Redis-ACL pro Rolle: Bridge RPC lesen/Antworten und Snapshots schreiben; ausschließlich der vertrauenswürdige Verifier-/Freigabedienst darf `build.apply`/`build.undo` im bestehenden Request-Stream veröffentlichen. Chat, LLM und Planner erhalten keinerlei Schreibberechtigung dafür; Website nur `GET festas:ai:public_status`. Kein `CONFIG`, `FLUSH*`, `KEYS`, kein Zugriff auf fremde Namespaces. Dedizierte Credentials und bei nicht vertrauenswürdigem Transport TLS; Redis nicht veröffentlichen. Die Beispiel-URL enthält absichtlich kein Credential und ist keine produktionsreife ACL-Konfiguration. Secret-Injektion über vom Betreiber freigegebenen Secret-Mechanismus; keine Credentials in URL-Logs oder Workflow-Ausgaben. Keine neuen öffentlichen HTTP-/WebSocket-Ports. Aktuell beweist `planHash` für sich allein keine Approval; ACL-/Publisher-Isolation ist ein zwingendes Freigabe-Gate.

## Paper-TPS und Verfügbarkeit

Nur bounded Snapshot-Capture und bestätigte Blockänderungen auf dem Main-Thread; IO, Redis, Serialisierung, Kompression und Undo-Journal asynchron, keine Paper-Objekte unerlaubt threadübergreifend verwenden. Claim-Adapter gemäß jeweiliger API sicher aufrufen. Read-RPCs: max. 16 geladene Chunks/Anfrage, 65.536 Blöcke, 1 MiB Antwort, 5 s Deadline; max. 2 parallele Anfragen und 30 Anfragen/Minute pro Agent. Build-RPCs besitzen eigene Größen-/Deadline-Limits aus `build.*`, höchstens 64 gesetzte Blöcke/Tick per Default. Bei TPS unter 18 nur pausieren; keine Chunks gewaltsam laden. Aktuelle Limits messen und administrativ reduzieren können, nicht durch LLM oder Chat erhöhen.

Exponential Backoff mit Jitter und Obergrenze für Reconnects; Bounded Queues, Deadlines, Circuit Breaker und keine unendlichen Retries. Restart- und Lease-Verlust lassen den Executor stoppen; er rekonsiliert vor Wiederholung jeden Block mit der aktuellen Welt. SQLite-Volume sichern und Restore testen, Redis-Verlust darf keine persistierten Checkpoints löschen. Alarme bei Konflikt, Claim-Fehler, Budgeterschöpfung und anhaltendem Offline-Zustand.

## Harte Kosten- und Ratenlimits

Gründung, Stadtplan, Stadtrundgang und Rezeptentwurf reservieren gemeinsam über SQLite einen Mindestabstand
(`PLANNER_INTERVAL_MINUTES`, Standard 6, mindestens 5 Minuten; höchstens 288 Free-Tier-Aufrufe pro Tag, weit unter dem
Flash-Lite-Tageslimit). Ein von älteren Releases gesetzter Wert 20 wird beim Deploy auf den neuen Standard migriert. Bei HTTP 429 wird ein bekannter `PerDay`-Quota-Identifier als
Tageslimit behandelt (24 Stunden Pause); andere 429 respektieren `Retry-After` und den konfigurierten
Mindestabstand. Provider-Fehlerdetails werden nicht geloggt. Die Provider-Sperre gilt auch für Chat.
Bestehende Deployments mit `gemini-2.5-flash` verwenden den gleich bepreisten Text-Nachfolger
`gemini-3.5-flash-lite` mit `MINIMAL`. Sichtbare Ausgabe und Thinking-Tokens werden zusammen
gegen das reservierte Ausgabelimit abgerechnet.
Bereits persistierte Survival-Aufträge laufen unabhängig davon mit Lease und `action_claim` weiter.

Die Gestaltungskritik hat einen separaten persistenten Mindestabstand in Höhe des Planerintervalls.
Gemini 3.1 Flash Lite und 2.5 Flash Lite wechseln sich ab (mindestens 20 bzw. 90 Minuten pro Modell).
Die Kalkulation `studio-lite-ceiling-v1` reserviert konservativ 0,30/2,50 USD pro Million
Eingabe-/Ausgabetokens, nicht als Zusage eines Tarifs. Gleiches Tagesbudget und gemeinsame
429-Sperre wie beim Hauptmodell. Keine Servertools; einzige Ausnahme ist die Bau-Recherche:
Nur mit separatem Free-Tier-Key, höchstens alle 45 Minuten (eigener Schlüssel `studio:research`),
nie während einer 429-Sperre und nie über den Tier-1-Pool darf `gemini-3.1-flash-lite` mit
`google_search`-Grounding antworten (Reservierung inklusive bis zu 16.000 Eingabetokens für
Suchergebnisse). Funktionsaufrufe bleiben verboten; Ergebnisse sind untrusted und werden nur als
bereinigte, begrenzte Gestaltungsprinzipien gespeichert. Ein 429 der Recherche pausiert nur die
Recherche (mindestens 6 Stunden), nicht die übrigen Free-Key-Aufrufe. Mit separatem Free-Tier-Key
werden dessen Planer-/Kritik-/Rechercheaufrufe zum Nominalpreis `free-tier-v1` (1 µUSD pro Million
Tokens) gebucht: Sie verbrauchen das Tagestokenbudget, aber nicht das USD-Tagesbudget, das so dem
Tier-1-Pool bleibt. Ein erschöpftes Budget erscheint als Fehlerkategorie `budget`. Nach Fehlern bleibt das betroffene
Modell für Kritiken 24 Stunden gesperrt; das Hauptmodell ist Reserve. `llm_model_*` zeigt
abgerechnete bzw. ungeklärte Anfragen pro UTC-Tag.
Bei einem Gateway-Fehler des Hauptplaners kann der nächste reguläre Planungsaufruf
3.1 Flash Lite nutzen, sofern dessen Wartezeit abgelaufen ist. Kein sofortiger
Zweitversuch, kein Ausweichen bei 429 oder erschöpftem Budget.

Bildkritik (`see`): Der Renderer `renderIso` (`@festas/verifier`) erzeugt deterministisch
PNG-Isometrien des Entwurfs. Nur der Gemini-Adapter akzeptiert Bilder (höchstens 2 PNGs à
≤600 KB, Signatur geprüft, als `inlineData` nach dem Text); andere Adapter lehnen Bilder ab,
Antworten mit `inlineData` werden weiterhin verworfen. Byte-/Tokenlimits des Gateways gelten für
den Text; jedes Bild reserviert zusätzlich pauschal 1.290 Eingabetokens. Zuerst der Free-Key
(Flash-Lite-Hauptmodell), mit eigenem Mindestabstand von 6 Minuten (`studio:vision`) und ohne
Aufruf während einer 429-Sperre; nur bei Free-Tier-Quote oder -Fehler springt die Pool-Rolle
`critic` (`gemini-3.6-flash`) ein. Die Rolle `studio` (Design-Studio: 3.1 Pro → Gemini 4
Hydrogen → 3.8 Flash) erhält als einzige erweiterte Pool-Grenzen (32.000 Bytes / 34.000
Eingabetokens, damit die vollen 32.000 Bytes Text samt Bildern reserviert werden können).
Der Bot handelt als Spieler ohne OP. Diese Aktionen sind nicht im `build.apply`-Undo-Journal.

Alle Provider-Aufrufe müssen über ein gemeinsames Gateway und atomare SQLite-Reservierung laufen. `MAX_DAILY_LLM_BUDGET_USD` und `MAX_DAILY_LLM_TOKENS` gelten insgesamt für Chat, Planung, Vision und Retries; UTC-Tag. Beispielwerte in `.env.example` sind Obergrenzen, keine Zusicherung tatsächlicher Rechnungen. Zusätzlich standardmäßig max. 30 Chat-Aufrufe/Minute global und 3/Minute pro Spieler, 1 Planung/20 Minuten, 2 Vision-Läufe pro Projekt plus initiale Prüfung, 2 Repair-Iterationen pro Ursprungsprojekt. Eingabe-/Ausgabetoken und Bildanzahl/-größe je Anfrage begrenzen; Timeouts und Retries zählen ebenfalls.

Vor jedem Request nach versionierter Preistabelle **Worst Case** inklusive maximaler Ausgabe- und Bildkosten reservieren; gleichzeitige Reservierungen in einer Transaktion gegen beide Tageslimits prüfen. Fehlen Preis, Usage, Budget, Wechselkurs oder zuverlässiger Zustand, nicht aufrufen. Nach Abschluss tatsächlichen Verbrauch verbuchen und ungenutzte Reservierung freigeben; bei Timeout/unklarem Provider-Ergebnis Reservierung konservativ behalten, bis sie belegbar abgerechnet werden kann. Keine Provider-Fallbacks, Retries oder neuen Projekte ohne erneute Reservierung. Provider-seitige Spending Caps zusätzlich setzen; wegen Rundung, Abrechnung und externer Preisänderungen sind lokale Schätzungen allein keine absolute Rechnungs-Garantie. Bei Budgetende Chat freundlich lokal ablehnen, Planung/Vision pausieren, keine Sicherheitsprüfung überspringen.

## Betrieb und Prüfung

Getrennte Dev-/Produktivwelt und Account verwenden. Berechtigungen, Bounds, Claim-Kombinationen und 1.21.4-Übersetzung vor jedem Release prüfen. Angriffe über Chat/LLM, geschützte Zonen, unbekannte Claims, Redis-Ausfall, TPS-Einbruch, Crash nach Weltaktion vor Checkpoint, Undo und parallele Budgetreservierungen müssen automatisiert bzw. im isolierten Integrationstest abgedeckt sein. Logs redigieren, minimieren, begrenzt aufbewahren. Bridge-Not-Aus muss neue und aktive Batches stoppen; weitere Bot-/LLM-Not-Aus-Integration ist separat nachzuweisen.
