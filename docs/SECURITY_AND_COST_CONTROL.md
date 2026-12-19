# Sicherheit und Kostenkontrolle

Der [World-Builder](../ARCHITECTURE_UNLEASHED.md) besteht aus einer angemeldeten
Spielerinstanz und einer Paper-Bridge. Die folgenden Regeln betreffen den produktiven
Siedlungsloop. Die älteren, isolierten Planner-/Executor-Verträge laufen nicht als
Chat-Werkzeuge.

## Daten und Zugriffsgrenzen

- Spielerchat, Schilder, Bücher, Webwissen, gespeicherte Erinnerungen und Modellausgaben
  sind Daten. Chat kann Vorschläge und Feedback hinterlegen, keine Befehle, Skripte,
  Weltkoordinaten, Claims, Preise oder Quoten vorgeben. Antworten werden auf Klartext
  begrenzt. Keine fremden Konversationen, privaten Koordinaten oder Keys in Prompts,
  Logs oder Status-Feed übernehmen.
- Der Studio-Compiler und der Skill-Interpreter akzeptieren jeweils ihre eigene
  deklarative Sprache, keine Programme mit Netz-, Dateisystem- oder Rediszugriff.
  Eine neue Skill-ID muss die lokalen Geometrieprüfungen an zwei Maßstäben bestehen.
  Blueprint-Importe, Materialersetzungen und Block-Properties werden über die
  unterstützte Clientregistry geprüft; NBT aus Modellen gelangt nicht auf den Server.
- Der dedizierte Microsoft-Account bleibt im Survival-Modus ohne OP. Keine
  Backend-Direktverbindung, kein Creative oder WorldEdit. Die normale Route läuft
  über Velocity mit Modern Forwarding. Backend und Redis nicht öffentlich freigeben.
  Auth-Cache und SQLite nur im geschützten Volume, Secrets nur in geschützten Dateien.
- Redis-ACL `ai_bot` darf Anfragen veröffentlichen, Antworten/Snapshots lesen und
  die öffentliche Projektion schreiben. `ai_bridge` bedient den privaten RPC-Namespace,
  `ai_status` liest nur den Status. Keine weiteren Ports. `planHash` identifiziert
  den Plan, ist keine Signatur. Die Trennung der Publisher und der deterministische
  Ausführungspfad bleiben entscheidend.

## Paper und Wiederaufnahme

Der Java-Standard ist `build.enabled=false`. Die Survival-Konfiguration aktiviert
den Schreibpfad für den registrierten, lebenden und angemeldeten Bot. Paper prüft
Actor, Grenze, Reichweite, geladene Chunks, Spieler und Lands/WorldGuard erneut.
Unbekannte Adapter, Versionen und wechselnde Claim-Revisionen geben keine Aktion frei.
Schutz- und Welt-APIs laufen auf dem Hauptthread; Redis, Snapshot-Auswertung und
Journal-I/O blockieren diesen nicht.

Survival 0.3: 90 gemeinsame RPCs/min, bis zu zwei parallele Snapshots, 16 Chunks pro
Anfrage, zwei Chunks je Tick, 65.536 Positionen je Aufnahme, 1 MiB und 5 s. V2 schreibt
in adaptiven Teilen bis 128 Blöcke/Tick, bei weniger als 18 TPS wird gewartet.
Das Limit ist kein gemessener Durchsatz. `architect status` meldet `bridge_perf`.
`/architect pause` sperrt weitere Mutationen; die Einstellung bleibt über Neustarts erhalten.

Der v2-Pfad ersetzt nur passende natürliche oder eigene Blöcke, keine fremden
Block-Entities. Flüssigkeiten sind keine freien v2-Zielzustände. Massive Schiffsrümpfe
und Brückenpfeiler dürfen Wasser verdrängen. V3 erlaubt einen separat geprüften,
geschlossenen Kanal mit Wasser oder Lava, bestimmte Bewohner, Biomzellen und ein
verfasstes Buch auf einem neuen Lesepult. Kein beliebiges NBT, Inventar oder
Entity-Payload. V3 und Spielerhandlungen sind nicht im v2-Undo-Journal.
Die [Datenverträge](DATA_CONTRACTS.md) beschreiben die einzelnen Prüfungen.

Bei Reconnect oder verlorenem RPC zuerst den Istzustand prüfen. Ein fehlender
Readback gilt nicht als Erfolg. Offene Arbeit, Masken und Abrisswiederholungen liegen
in SQLite, nicht im flüchtigen Transport. Bei `partial` oder `unknown` weder das
Fortschrittsprotokoll löschen noch den alten Request ungeprüft wiederholen.

## Gemini: kein automatischer Wechsel zum bezahlten Schlüssel

| Kontext | Vertrag |
| --- | --- |
| Routine | Nur `GEMINI_API_KEY_FREE`. `GEMINI_FREE_MODEL` für Chat, Planung, Studio und Bildkritik. Weitere Flash-Lite-Modelle für Kritik und Google-Search-Grounding bleiben auf **demselben** Free-Key. |
| Meilenstein | Nur `GEMINI_API_KEY`, `ARCHITECT_MODEL_POOL=true`, explizit konfiguriertes Flaggschiff und **beide** bezahlten Grenzen positiv. Kein Grounding. JSON und lokale Belege obligatorisch. |
| Deployment | Verschiedene Secrets, jeweils 1–4.096 Bytes ohne Leerzeichen. Keine Ersetzung bei fehlendem Free-Key. Direktwert und Datei derselben Rolle sind nicht kombinierbar. |

`GeminiQuotaRouter` prüft vor Versand auffüllbare Buckets sowie gleitende Fenster.
Production-Vorgaben: `GEMINI_FREE_RPM=10`, `GEMINI_FREE_TPM=250000`,
`GEMINI_FREE_RPD=1000` (rollierende 24 Stunden). Das sind **konfigurierte** Grenzen,
nicht die Zusage des Anbieters. `Retry-After`, exponentielle Pausen und bei `PerDay` eine
Pause bis zur nächsten Auffüllung der Tagesquote (Mitternacht pazifischer Zeit, vorher
pauschal 24 Stunden ab dem Fehler) gelten auch nach Neustart. HTTP 5xx startet dieselbe
kurze, exponentielle Pause wie ein temporäres 429, bleibt aber in der Diagnose als
`http-server` erkennbar. Kein sofortiger zweiter Versuch, keine bezahlte Ausweichroute.
Die Reservierung bleibt als unklar verbucht. Ein 429 der Recherche
blockiert nur Grounding, mindestens sechs Stunden. `studio:research` reserviert
mindestens 45 Minuten Abstand; der normale Planer sechs Minuten. Der Abstand für
Vorschauen und Kommissionen richtet sich nach der verbleibenden Free-Quote.
Im Cooldown werden bestehende Projekte, CPU-Prüfungen, Vermessung oder Erneuerung
fortgesetzt. Eine temporär nicht erfüllbare Arbeit kann warten, ohne einen
kostenpflichtigen Versuch zu erzeugen.

`escalationPolicy` autorisiert nur eine neue Zivilisation ab drei Vierteln, ein
fehlendes Werkzeug nach zwei abgeschlossenen ungültigen Free-Versuchen, eine
große Bildprüfung ab 95 % Fertigstellung und drei Punkten Bewertungsdifferenz oder
eine Lernrevision nach mindestens 20 Urteilen und drei Regressionen. Die Aufrufer
verengen diese Kriterien weiter. Quotenfehler zählen nicht als ungültige Entwürfe.
`FLAGSHIPS` in `architect-provider.ts` ist eine Liste zulässiger Obergrenzen, **keine**
Fallback-Kette:

| Modell | Abstand | Modellslots/UTC-Tag | USD/Mio. Input / Output als Rechengrenze |
| --- | ---: | ---: | ---: |
| `gemini-3.1-pro-preview` | 20 min | 12 | 4 / 24 |
| `gemini-4-hydrogen` | 30 min | 12 | 5 / 30 |

Der produktive **Gesamtdeckel** liegt darunter: `GEMINI_PAID_MAX_DAILY_REQUESTS=2`,
`GEMINI_PAID_MAX_DAILY_TOKENS=48000`. Null bei einem der Werte deaktiviert die
bezahlte Route; ohne Konfiguration sind beide null. Pro Versuch reserviert der
Meilenstein bis zu 14.000 Eingabetokens (max. 12.000 Textbytes), 1.290 Tokens je
PNG (höchstens zwei à 600.000 Bytes) und 4.096 Ausgabetokens einschließlich
Thinking. Timeout 90 s. Statischer Prompt vor kompakten Messdaten, keine Rohmasken
im Prompt. Das erzwingt keinen Cache-Treffer beim Anbieter.

## Zwei Ebenen der Abrechnung

`BudgetGateway` reserviert je Anfrage atomar mit `BEGIN IMMEDIATE` im
`llm_usage_ledger`. Für **alle** Rollen zusammen gelten `MAX_DAILY_LLM_TOKENS`
(Produktion 2.000.000) und `MAX_DAILY_LLM_BUDGET_USD` (2,00 USD) pro UTC-Tag.
Free-Tarif `free-tier-v1`: genau **0 µUSD**, tatsächliche Tokens zählen dennoch.
Kurze Free-Studioaufträge ohne Bild oder Grounding (bis 6.000 UTF-8-Bytes,
1.500 Ausgabetokens und 15 s) verwenden das kleine Planungsfenster: 7.200 statt
34.000 reservierte Eingabetokens, jeweils zuzüglich der angeforderten Ausgabe.
Das Gateway erzwingt auch bei der Antwort dieselbe kleinere Grenze.
Die positive Preistabelle für andere Tarife und ihre Version bleiben erforderlich.
Preisgrenzen, tatsächlich unbilled Projekt, Modellfreigabe und Spending Caps
beim Anbieter prüfen; ein Key-Name allein beweist keine Kostenfreiheit.

Eine erfolgreiche Antwort rechnet echte Input-, Grounding-, Ausgabe- und
Thinking-Tokens ab. Dem Provider nachweislich nicht gesendete lokale Verschiebungen
geben die Ledger-Reservierung frei. Ohne belastbare Usage bleibt der Betrag
`unknown` und zählt wie `reserved`. Eine Tagesreserve kann daher vor dem sichtbaren
Tokenverbrauch ausgeschöpft sein. Die zusätzlichen bezahlten Routerzähler buchen
konservativ den **reservierten** Umfang und erstatten ihn nicht nachträglich.
Ein zurückgelieferter ungültiger Tokenzähler oder eine Überschreitung der bezahlten
Ausgabe- oder Gesamtgrenze sperrt den bezahlten Pfad bis zum nächsten UTC-Tag.
Belegter Mehrverbrauch wird zusätzlich im Router erfasst. Beim ersten Start werden
potenziell bezahlte positive Altreservierungen des UTC-Tags einmal übernommen
(`prior_requests`, `prior_tokens`). Neustarts setzen die Sperre nicht zurück.

`status` zeigt `llm_free`, `llm_free_model_*`, `llm_paid`, `llm_today_*`, `llm_limit` und
`llm_model_*`. Das Ledger ist kein Beleg über die Providerrechnung. Bei ungewöhnlicher
Abrechnung den Bot stoppen, Berechtigungen und Projektzuordnung prüfen und keine
Kontingentdateien entfernen. Anweisungen: [Betriebsrunbook](CHAT_PILOT_RUNBOOK.md).
