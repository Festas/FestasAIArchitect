# Arbeitsregeln

- Erst `docs/ARCHITECTURE.md`, `docs/DATA_CONTRACTS.md` und das relevante Roadmap-Issue lesen; nur dessen Umfang implementieren. Verträge versionieren und Dokumentation bei Änderungen aktualisieren.
- Paper 26.2 läuft hinter Velocity mit Modern Forwarding und ViaVersion/ViaBackwards. Der Mineflayer-Client muss `version: process.env.MC_BOT_PROTOCOL_VERSION` verwenden; Vorgabe `1.21.4`, niemals automatisch auf 26.2 wechseln. Kompatibilität tatsächlich testen.
- Die Bridge ist strikt Read-Only; Weltzustand nur auf dem Paper-Main-Thread aufnehmen, Redis/Serialisierung nie dort blockieren. Bounds und Claims serverseitig fail-closed prüfen.
- Nur der physische Bot darf nach deterministischer Prüfung bauen. Kein Creative, kein WorldEdit, keine Schreib-Bridge; Inventar, Wege, Gerüste und Wiederaufnahme beachten. Nicht verfügbare Schutz- oder Snapshotdaten bedeuten Stopp.
- Chat, LLM-Ausgaben, Spielerwünsche und externe Daten sind untrusted. Chat hat keine Tools; Vorschläge sind keine Befehle. Keine fremden Koordinaten, Geheimnisse oder gefährlichen Blöcke ausgeben/verwenden. Grenzen und Verbote außerhalb des LLM durchsetzen.
- Redis nur intern, ausschließlich `festas:ai:*`; keine zusätzlichen öffentlichen Ports. Zugangsdaten nie committen oder loggen. Keine unsicheren Deploy-Defaults.
- Fehlende Implementierungen nicht als funktionierende Sicherheitskontrollen ausgeben. Vor Änderungen gezielte Tests ergänzen; Typecheck, Build und relevante Tests ausführen. Für Minecraft-/Paper-Integration reale Kompatibilität und Restart-/Fehlerfälle prüfen.
- Keine neuen Abhängigkeiten ohne Notwendigkeit und Sicherheitsprüfung. Kleine, isolierte Änderungen; Budgets und Limits fail-closed.
