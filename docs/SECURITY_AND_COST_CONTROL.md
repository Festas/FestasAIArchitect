# Sicherheit und Kostenkontrolle

Dies sind verbindliche Anforderungen für Folgearbeiten, keine Behauptung über bereits existierende Kontrollen. Bis zu deren Implementierung darf das Scaffold nicht produktiv eingesetzt werden.

## Trust Boundaries und Prompt Injection

- Spielerchat, Bücher, Schilder, LLM-Ausgaben, Vorlagenmetadaten und gespeicherte Erinnerungen sind Daten, niemals Systemanweisungen. Eingaben vor Verarbeitung längenbegrenzen, rate-limitieren und im Prompt klar als untrusted abgrenzen. Trennung allein ist keine Sicherheitskontrolle.
- System-1-Chat erhält nur freigegebene Projektzusammenfassung und minimierte, spielergebundene Gesprächserinnerung; keine Secrets, fremden Koordinaten, Claims oder fremde Konversationen. Tool-Schema ist leer, keine Weiterleitung von Befehlen an Minecraft. Ausgaben und Logs filtern; Speicherung zeitlich begrenzen und Löschung ermöglichen.
- Ein Wunsch wird höchstens als `player_suggestions`-Datensatz markiert und vom Planner als unverbindliche Eingabe behandelt. Keine Chat-Anweisung kann Bounds, Geschwindigkeit, Schutz, Regeln oder Budget ändern. System-2-Resultate per Schema/Whitelist prüfen und deterministisch unabhängig validieren.
- Jede Aktion, einschließlich Abbau, temporärer Gerüste, Reparatur und Weg, braucht aktuellen zulässigen Welt-/Block-/Claim-Zustand und Bounds. Verbote für TNT, Lava, Feuerzeug, Endkristalle und Command-Blöcke gelten für Items **und** Blockzustände, Varianten und alle erzeugten Operationen; zentrale versionierte Allowlist ist vorzuziehen. Fehlende Daten, unbekannte Blöcke/Claims, Schutzadapterfehler, widersprüchlicher Weltzustand oder Timeout: pausieren, nicht schätzen.
- Nicht aufgrund von Chat/LLM arbitrary Commands, Shell, URLs, Template-Pfade oder Redis-Keys ausführen. Pfade auf registrierte Templates begrenzen, Screenshots nur an den konfigurierten Provider senden, keine zufälligen Spieler/privaten Inhalte erfassen.

## Identität und Netzwerk

Dedizierter Microsoft-authentifizierter Minecraft-Account mit minimalen Rechten; nie OP, kein Creative, kein WorldEdit. Auth-Tokens nur im geschützten persistenten Volume, Dateirechte auf nichtprivilegierten Service-Account beschränken, Rotation/Widerruf vorsehen, niemals im Image, Git, Logs oder Status-Feed. Velocity Modern Forwarding muss auf Proxy und Backends korrekt und konsistent konfiguriert sein; Backend-Zugriff mittels Host-Firewall und privatem Netz nur für Proxy erlauben. Forwarding-Secret ausschließlich im Infrastruktur-Secret-Store, nie im Bot. Nicht durch Offline-Mode/umgangenen Proxy testen.

Redis-ACL pro Rolle: Bridge RPC lesen/Antworten und Snapshots schreiben; Planner/Verifier/Bot nur erforderliche `festas:ai:*`-Keys und Befehle; Website nur `GET festas:ai:public_status`. Kein `CONFIG`, `FLUSH*`, `KEYS`, kein Zugriff auf fremde Namespaces. Dedizierte Credentials und bei nicht vertrauenswürdigem Transport TLS; Redis nicht veröffentlichen. Die Beispiel-URL enthält absichtlich kein Credential und ist keine produktionsreife ACL-Konfiguration. Secret-Injektion über vom Betreiber freigegebenen Secret-Mechanismus; keine Credentials in URL-Logs oder Workflow-Ausgaben. Keine neuen öffentlichen HTTP-/WebSocket-Ports.

## Paper-TPS und Verfügbarkeit

Nur ein begrenzter Snapshot-Capture auf dem Main-Thread, immutable `ChunkSnapshot` weitergeben; IO, Redis, Serialisierung und Kompression asynchron, keine Paper-Objekte unerlaubt threadübergreifend verwenden. Claim-Adapter gemäß jeweiliger API sicher aufrufen. Beschränkungen: max. 16 geladene Chunks/Anfrage, 65.536 Blöcke, 1 MiB Antwort, 5 s Deadline; max. 2 parallele Anfragen und 30 Anfragen/Minute pro Agent. Capture über Ticks budgetieren, z. B. höchstens 2 Chunks/Tick und max. 2 ms eigener Main-Thread-Arbeit pro Tick. Bei TPS unter 18 oder unbekannter Last nur pausieren; keine Chunks gewaltsam laden. Aktuelle Limits messen und administrativ reduzieren können, nicht durch LLM oder Chat erhöhen.

Exponential Backoff mit Jitter und Obergrenze für Reconnects; Bounded Queues, Deadlines, Circuit Breaker und keine unendlichen Retries. Restart- und Lease-Verlust lassen den Executor stoppen; er rekonsiliert vor Wiederholung jeden Block mit der aktuellen Welt. SQLite-Volume sichern und Restore testen, Redis-Verlust darf keine persistierten Checkpoints löschen. Alarme bei Konflikt, Claim-Fehler, Budgeterschöpfung und anhaltendem Offline-Zustand.

## Harte Kosten- und Ratenlimits

Alle Provider-Aufrufe müssen über ein gemeinsames Gateway und atomare SQLite-Reservierung laufen. `MAX_DAILY_LLM_BUDGET_USD` und `MAX_DAILY_LLM_TOKENS` gelten insgesamt für Chat, Planung, Vision und Retries; UTC-Tag. Beispielwerte in `.env.example` sind Obergrenzen, keine Zusicherung tatsächlicher Rechnungen. Zusätzlich standardmäßig max. 30 Chat-Aufrufe/Minute global und 3/Minute pro Spieler, 1 Planung/20 Minuten, 2 Vision-Läufe pro Projekt plus initiale Prüfung, 2 Repair-Iterationen pro Ursprungsprojekt. Eingabe-/Ausgabetoken und Bildanzahl/-größe je Anfrage begrenzen; Timeouts und Retries zählen ebenfalls.

Vor jedem Request nach versionierter Preistabelle **Worst Case** inklusive maximaler Ausgabe- und Bildkosten reservieren; gleichzeitige Reservierungen in einer Transaktion gegen beide Tageslimits prüfen. Fehlen Preis, Usage, Budget, Wechselkurs oder zuverlässiger Zustand, nicht aufrufen. Nach Abschluss tatsächlichen Verbrauch verbuchen und ungenutzte Reservierung freigeben; bei Timeout/unklarem Provider-Ergebnis Reservierung konservativ behalten, bis sie belegbar abgerechnet werden kann. Keine Provider-Fallbacks, Retries oder neuen Projekte ohne erneute Reservierung. Provider-seitige Spending Caps zusätzlich setzen; wegen Rundung, Abrechnung und externer Preisänderungen sind lokale Schätzungen allein keine absolute Rechnungs-Garantie. Bei Budgetende Chat freundlich lokal ablehnen, Planung/Vision pausieren, keine Sicherheitsprüfung überspringen.

## Betrieb und Prüfung

Getrennte Dev-/Produktivwelt und Account verwenden. Berechtigungen, Bounds, Claim-Kombinationen und 1.21.4-Übersetzung vor jedem Release prüfen. Angriffe über Chat/LLM, geschützte Zonen, unbekannte Claims, Redis-Ausfall, TPS-Einbruch, Crash nach Weltaktion vor Checkpoint und parallele Budgetreservierungen müssen automatisiert bzw. im isolierten Integrationstest abgedeckt sein. Logs redigieren, minimieren, begrenzt aufbewahren. Not-Aus muss Bot-Ausführung und LLM-Aufrufe stoppen, ohne Minecraft-Dienste zu verändern.
