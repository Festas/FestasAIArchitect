package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.util.List;

/**
 * The architect's recent path as an atlas-shaped document with one set and one line, so it goes through the same
 * escaping and marker conversion as everything else on the map. It carries no name or identifier of a person.
 */
final class TrailDocument {
    static final String SET = "spur";
    /** The atlas contract allows 64 vertices per line. */
    static final int MAX_VERTICES = 64;

    private TrailDocument() {}

    /** Null when there is no line to draw yet. */
    static JsonObject of(String world, List<double[]> path) {
        if (path.size() < 2) return null;
        int stride = (int) Math.ceil((path.size() - 1) / (double) (MAX_VERTICES - 1));
        JsonArray points = new JsonArray();
        for (int index = 0; index < path.size(); index += stride) points.add(vertex(path.get(index)));
        if ((path.size() - 1) % stride != 0) points.add(vertex(path.get(path.size() - 1)));

        JsonArray rows = new JsonArray();
        rows.add(row("Punkte", String.valueOf(path.size())));
        rows.add(row("Welt", world));
        JsonObject detail = new JsonObject();
        detail.addProperty("title", "Weg des Architekten");
        detail.add("rows", rows);
        JsonObject line = new JsonObject();
        line.addProperty("type", "line");
        line.addProperty("id", "architekt");
        line.addProperty("label", "Letzter Weg des Architekten");
        line.add("points", points);
        line.addProperty("color", "#ffd34d");
        line.addProperty("width", 3);
        line.add("detail", detail);
        JsonArray markers = new JsonArray();
        markers.add(line);
        JsonObject set = new JsonObject();
        set.addProperty("id", SET);
        set.addProperty("label", "Spur des Architekten");
        set.addProperty("defaultHidden", false);
        set.addProperty("sorting", 900);
        set.add("markers", markers);
        JsonArray sets = new JsonArray();
        sets.add(set);
        JsonObject document = new JsonObject();
        document.addProperty("schemaVersion", 1);
        document.addProperty("world", world);
        document.addProperty("revision", "0".repeat(64));
        document.add("sets", sets);
        return document;
    }

    private static JsonArray vertex(double[] at) {
        JsonArray triple = new JsonArray();
        triple.add((int) Math.floor(at[0]));
        triple.add((int) Math.floor(at[1]));
        triple.add((int) Math.floor(at[2]));
        return triple;
    }

    private static JsonArray row(String key, String value) {
        JsonArray pair = new JsonArray();
        pair.add(key);
        pair.add(value);
        return pair;
    }
}
