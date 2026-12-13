# Copilot-Anweisungen

`AGENTS.md` und die Dokumente in `docs/` sind verbindlich. Implementiere jeweils nur den angefragten Roadmap-Meilenstein, ergänze gezielte Tests und aktualisiere betroffene Verträge. Das aktuelle Gerüst ist nicht betriebsfähig.

- Minecraft: Velocity Modern Forwarding; Paper 26.2 über ViaVersion/ViaBackwards; Mineflayer explizit mit `MC_BOT_PROTOCOL_VERSION` (Default `1.21.4`), kein Auto-Detect.
- Bridge nur lesend; Snapshot auf Main-Thread, Verarbeitung/Redis asynchron. Bounds und Claims fail-closed. Keine Welt-, Entity- oder Inventaränderungen durch das Plugin.
- Aktionen ausschließlich als physischer Survival-Spieler nach deterministischen Bounds-, Claim-, Material- und Blockprüfungen. Nach Neustarts Weltzustand vor Wiederholung prüfen.
- Chat ist untrusted und hat keinerlei Aktions-Tools; Wünsche sind ausschließlich unverbindliche Vorschläge. LLM-Ausgaben niemals direkt ausführen. Keine Geheimnisse oder fremden Koordinaten offenlegen.
- Redis nur intern unter `festas:ai:*`, keine öffentlichen Ports; Credentials nicht loggen. Harte Kosten-, Zeit-, Größen- und Ratenlimits, bei Unsicherheit stoppen.
- `npm run check`, `npm run build`, relevante Tests und bei Plugin-Änderungen den Gradle-Build ausführen; Integration gegen reale Proxy-/Paper-Versionen testen.
