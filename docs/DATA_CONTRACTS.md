# Datenverträge v1 (Bridge) und SQLite v2 (Meilenstein 1)

Die Redis-RPC-, Terrain-, Volumen- und Claim-Verträge v1 werden von `packages/shared` validiert und von `plugins/paper-ai-bridge` für Bridge-Anfragen verwendet. Bau-, Job-, Linter- und Website-Verträge bleiben Folgearbeit. Das lokale Chat-Gedächtnis und Kosten-Ledger aus Meilenstein 1 sind als additive SQLite-Schemaversion 2 implementiert. UTF-8/JSON, UTC-Zeitstempel in RFC 3339, IDs als UUID, Minecraft-Blockzustände als Namespaced-IDs inklusive sortierter Properties. Koordinaten sind ganzzahlige Weltkoordinaten, Grenzen inklusiv; Rotation ist im Uhrzeigersinn um Y und nur 0/90/180/270 Grad. Keine privaten Daten oder Credentials in Redis-Keys. Validatoren müssen unbekannte Felder und unbekannte Schema-Versionen ablehnen. Bei Änderungen neue Version einführen; Nachrichten niemals allein aufgrund eines LLM-Ergebnisses akzeptieren.

## Redis: Keys, Lebensdauer und Transport

| Key/Channel | Typ / Zugriff | Zweck |
|---|---|---|
| `festas:ai:rpc:requests` | Stream, Bot/Planner schreiben, Bridge liest Consumer Group `bridge` | begrenzte RPC-Anfragen |
| `festas:ai:rpc:reply:<requestId>` | String, Bridge schreibt, Anfrager liest; TTL 60 s | eine Antwort je Anfrage |
| `festas:ai:snapshot:<snapshotId>` | String, Bridge schreibt, interne Leser; TTL 60 s | Terrain- oder Volumen-Snapshot |
| `festas:ai:lease:executor` | String, Executor; TTL 30 s, atomare Renewal | Lease mit monotonem Fencing-Token aus durablem Store |
| `festas:ai:public_status` | String, Status-Publisher schreibt, Website-Adapter liest; TTL 120 s | ausschließlich öffentliche Projektion |

Es gibt keinen öffentlichen Redis-Port und keine Redis-basierte, allein dauerhafte Bau-Queue: SQLite ist Source of Truth. Redis-Streams dienen nur RPC; Nachrichten enthalten JSON im Feld `payload`. XACK erst nach vollständiger Bearbeitung/Antwort; verwaiste Einträge mit XAUTOCLAIM zurückholen, begrenzt trimmen und IDs deduplizieren. Consumer dürfen bei fehlender Antwort/Timeout nicht von Erfolg ausgehen. RPC ist at-least-once, nicht exactly-once. Snapshot-/Antwort-TTL ist kein Sicherheitsbeweis; vor Ausführung Claim- und Blockzustand erneut prüfen.

Die Paper-Bridge verwendet Consumer Group `bridge`, einen konfigurierten Consumer-Namen sowie einen kurzlebigen `festas:ai:rpc:lock:<requestId>`-Key (`SET NX PX 10000`) zur Deduplizierung laufender Wiederholungen. Antworten und Snapshots laufen jeweils mit TTL 60 Sekunden. Der Request-Stream wird erst ab 100 bestätigten Antworten und nur dann auf ungefähr 10.000 Einträge begrenzt, wenn keine Consumer-Group Pending-Entries meldet. Das Plugin verarbeitet Anfragen nur im festen Namespace `festas:ai`; die konfigurierbare Prefix-Angabe muss genau diesem Wert entsprechen.

RPC-Request: `{"schemaVersion":1,"requestId":"<uuid>","deadline":"<RFC3339>","operation":"terrain|volume|claims","bounds":{"world":"survival","min":[0,64,0],"max":[15,80,15]}}`. `operation` ist genau einer der drei Werte, nicht der dargestellte zusammengesetzte String. Response: `{"schemaVersion":1,"requestId":"<uuid>","status":"ok|error","snapshotKey":"festas:ai:snapshot:<uuid>","error":null}`. Bei `ok` ist `error` null und `snapshotKey` Pflicht; bei `error` ist `snapshotKey` null und `error` ein Objekt `{"code":"BOUNDS|CLAIMS_UNKNOWN|UNLOADED|LIMIT|TIMEOUT|INTERNAL","message":"<redacted>"}`. Auch hier sind `status` und `code` jeweils einzelne Enumwerte. Nur UUID-Keys und exakt zugehörige Antwort annehmen. Anfragen mit abgelaufener Deadline, anderer Welt, außerhalb der Whitelist, unzulässigen Volumen oder unbekanntem Claim-Status ablehnen. Defaults: maximal 16 Chunks bzw. 65.536 Blöcke/Anfrage, 1 MiB serialisierte Antwort, 5 s Deadline; bei Überschreitung explizit `LIMIT`, nicht abschneiden. Keine impliziten Chunk-Loads.

## JSON Schema

Der folgende gemeinsame JSON-Schema-2020-12-Katalog ist normativ. Ein einzelner Payload wird gegen den passenden `$defs`-Eintrag validiert; weitere semantische Regeln stehen darunter. `schemaVersion` ist bei allen Wurzeln Pflicht und `1`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://mc.festas-builds.com/schemas/ai-v1.json",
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
      "required":["schemaVersion","jobId","projectId","planHash","snapshotId","claimRevision","templateId","templateHash","anchor","rotation","palette","operations","repairIteration","approvalExpiresAt"],
      "properties":{
        "schemaVersion":{"const":1},"jobId":{"$ref":"#/$defs/id"},"projectId":{"$ref":"#/$defs/id"},
        "planHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},"snapshotId":{"$ref":"#/$defs/id"},
        "claimRevision":{"type":"string","minLength":1,"maxLength":128},"templateId":{"type":"string","minLength":1,"maxLength":128},
        "templateHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},"anchor":{"$ref":"#/$defs/vec"},"rotation":{"enum":[0,90,180,270]},
        "palette":{"type":"object","maxProperties":256,"additionalProperties":{"type":"string","minLength":1,"maxLength":256}},
        "operations":{"type":"array","minItems":1,"maxItems":65536,"items":{"$ref":"#/$defs/operation"}},
        "repairIteration":{"type":"integer","minimum":0,"maximum":2},"approvalExpiresAt":{"$ref":"#/$defs/time"}
      }
    },
    "operation": {
      "type":"object","additionalProperties":false,"required":["sequence","position","expectedBefore","desiredAfter","purpose"],
      "properties":{"sequence":{"type":"integer","minimum":0},"position":{"$ref":"#/$defs/vec"},
        "expectedBefore":{"type":"string","minLength":1,"maxLength":256},"desiredAfter":{"type":"string","minLength":1,"maxLength":256},
        "purpose":{"enum":["structure","foundation","grading","path","scaffold","scaffold_removal"]}}
    },
    "issue": {
      "type":"object","additionalProperties":false,"required":["code","message","position"],
      "properties":{"code":{"type":"string","minLength":1,"maxLength":64},"message":{"type":"string","maxLength":512},"position":{"oneOf":[{"$ref":"#/$defs/vec"},{"type":"null"}]}}
    },
    "linterReport": {
      "type":"object","additionalProperties":false,"required":["schemaVersion","jobId","planHash","snapshotId","claimRevision","passed","issues","materials"],
      "properties":{"schemaVersion":{"const":1},"jobId":{"$ref":"#/$defs/id"},"planHash":{"type":"string","pattern":"^[a-f0-9]{64}$"},
        "snapshotId":{"$ref":"#/$defs/id"},"claimRevision":{"type":"string","minLength":1,"maxLength":128},"passed":{"type":"boolean"},
        "issues":{"type":"array","maxItems":256,"items":{"$ref":"#/$defs/issue"}},
        "materials":{"type":"object","maxProperties":256,"additionalProperties":{"type":"integer","minimum":0}}}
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

Zusätzliche Invarianten: `min <= max` je Achse, Anfragen vollständig innerhalb der konfigurierten Bounds. `terrain.columns` enthält genau eine Spalte pro X/Z, keine Duplikate; `slope` ist maximaler absoluter Y-Unterschied zu einer direkt benachbarten Spalte, unbekannte Nachbarn verhindern Freigabe. `waterY` ist null oder die obere Wasseroberfläche. Ein `claims`-RPC liefert denselben `terrain`-Vertrag mit aktuellem `claim` je Spalte. Volume-Indizes laufen X zuerst, dann Z, dann Y; Länge entspricht exakt dem Bounds-Volumen, jeder Index liegt in der Palette. Unknown-/unloaded-Zellen werden niemals als Luft kodiert. Snapshot und Claim-Revision müssen aus einer konsistenten, zeitlich begrenzten Aufnahme stammen; andernfalls ablehnen. Die Bridge kennt alle konfigurierten Claim-Adapter, deren kombinierte Revision und deren Abdeckungsbereich; ein einzelnes `unknown` ist nicht baubar.

`job.operations` ist vollständig expandiert, lückenlos und eindeutig nach `sequence` ab 0 sortiert; alle Koordinaten inklusive Zwischenzuständen werden geprüft. Der Weltname stammt aus dem Snapshot. `planHash` ist SHA-256 der UTF-8-JSON-Repräsentation des Jobs ohne `planHash` und `approvalExpiresAt`, kanonisiert nach RFC 8785; `templateHash` ist SHA-256 der unveränderten Template-Bytes. `passed=true` nur bei leerer `issues`-Liste und nach erfolgreichem vollständigem Preflight; Report, Job, Snapshot und Claim-Revision müssen exakt übereinstimmen. `materials` enthält Gesamtbedarf inkl. Weg, Fundament und Gerüst; fehlendes Material ergibt einen Fehler. Ein Repair ist ein neuer Job mit derselben `projectId` und erhöhter `repairIteration`, nicht eine direkte Ausführung des Vision-Texts. `format` muss durch den Validator tatsächlich überprüft werden. Maximalgrößen sind zusätzlich serverseitig vor JSON-Parsing durchzusetzen.

## SQLite v1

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

Die Bot-Datenbank setzt `PRAGMA user_version=2`, aktiviert Foreign Keys, WAL und `busy_timeout=5000`; Datenbank und dediziertes Datenverzeichnis erhalten restriktive Dateirechte. Bei einem vorhandenen Datenbankstand aus dem v1-Entwurf werden `conversation_memory` nach `player_memories`, `llm_usage` nach `llm_usage_ledger` und fehlende Spielernamen-/Preistabellenspalten additiv migriert. Neuere unbekannte `user_version`-Werte werden abgelehnt.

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

## Website-Feed

Beispiel: `{"schemaVersion":1,"updatedAt":"2026-01-01T12:00:00Z","state":"building","project":"Markthalle","progressPercent":42,"chronicle":[{"at":"2026-01-01T11:00:00Z","summary":"Der Marktplatz wächst."}]}`. Publisher schreibt atomar das komplette validierte JSON mit TTL. Website-Adapter erhält per Redis-ACL ausschließlich Leserecht auf `festas:ai:public_status`, validiert Schema und Alter und zeigt nach Ablauf „offline/Status veraltet“. Alternativer Datei-Export: temporäre Datei und atomisches Rename, gleiche Validierung/Altersprüfung. Kein Spielername, Chat, Weltkoordinate, Claim, Secret, Inventar oder interne Fehlermeldung im Feed; Texte begrenzen und auf der Website als Text escapen.
