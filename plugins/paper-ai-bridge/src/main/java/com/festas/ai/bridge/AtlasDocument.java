package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Pattern;

/**
 * The display-only live-map document the architect publishes. {@link #validate} mirrors the Zod contract
 * in packages/shared/src/atlas-bridge.ts field for field, and {@link #markerSets} turns a validated document
 * into BlueMap marker JSON. Nothing here touches Bukkit, BlueMap classes or a block.
 */
final class AtlasDocument {
    static final int MAX_SETS = 8;
    static final int MAX_SET_MARKERS = 600;
    static final int MAX_MARKERS = 2_000;
    static final String OPERATION = "atlas.publish";
    /** Beyond this many markers a set stays out of BlueMap's marker list, so the list never turns into noise. */
    private static final int LISTED_LIMIT = 80;
    private static final double VISIBLE_DISTANCE = 10_000_000D;

    private static final Pattern SLUG = Pattern.compile("[a-z0-9][a-z0-9_-]{0,63}");
    private static final Pattern COLOR = Pattern.compile("#[0-9a-f]{6}");
    private static final Pattern REVISION = Pattern.compile("[a-f0-9]{64}");
    private static final Pattern LABEL = Pattern.compile("[\\p{L}\\p{N} .,:;!?'()_+/-]+");
    private static final Pattern ROW_KEY = Pattern.compile("[\\p{L}\\p{N} .:/-]+");
    private static final Pattern LINE = Pattern.compile("[^\\p{C}<>]+");
    private static final Pattern BODY = Pattern.compile("[^\\p{Cc}<>]+");
    private static final Pattern INTEGER = Pattern.compile("-?(0|[1-9][0-9]{0,11})");
    private static final Set<String> ICONS = Set.of("civilization", "landmark", "chronicle", "ruin");
    private static final Set<String> BODY_KEYS = Set.of("schemaVersion", "world", "revision", "sets");
    private static final Set<String> REQUEST_KEYS = Set.of(
            "schemaVersion", "world", "revision", "sets", "requestId", "deadline", "operation");
    private static final Set<String> SET_KEYS = Set.of("id", "label", "defaultHidden", "sorting", "markers");
    private static final Set<String> POI_KEYS = Set.of("type", "id", "label", "position", "icon", "detail");
    private static final Set<String> AREA_KEYS = Set.of(
            "type", "id", "label", "points", "minY", "maxY", "color", "opacity", "extrude", "detail");
    private static final Set<String> LINE_KEYS = Set.of("type", "id", "label", "points", "color", "width", "detail");
    private static final Set<String> DETAIL_KEYS = Set.of("title", "rows", "body");

    private AtlasDocument() {}

    record Parsed(String world, String revision, int sets, int markers) {}

    /** Throws {@code LIMIT} for size breaches and {@code INTERNAL} for any other contract violation. */
    static Parsed validate(JsonObject root, boolean request) throws AtlasException {
        object(root, "document", request ? REQUEST_KEYS : BODY_KEYS, request ? REQUEST_KEYS : BODY_KEYS);
        if (!"1".equals(integerText(root, "schemaVersion", "schemaVersion"))) throw invalid("Unsupported schemaVersion");
        if (request) {
            String id = plain(root, "requestId", 36, false);
            try {
                if (!UUID.fromString(id).toString().equals(id)) throw invalid("requestId must be a lowercase UUID");
            } catch (IllegalArgumentException exception) {
                throw invalid("requestId must be a lowercase UUID");
            }
            plain(root, "deadline", 64, false);
            if (!OPERATION.equals(plain(root, "operation", 32, false))) throw invalid("Unexpected operation");
        }
        String world = plain(root, "world", 128, false);
        if (world.isEmpty()) throw invalid("world is empty");
        String revision = plain(root, "revision", 64, false);
        if (!REVISION.matcher(revision).matches()) throw invalid("revision must be a sha-256 digest");
        JsonArray sets = array(root, "sets", MAX_SETS, 0);
        Set<String> setIds = new LinkedHashSet<>();
        int total = 0;
        for (int index = 0; index < sets.size(); index++) {
            JsonObject set = object(sets.get(index), "sets[" + index + "]", SET_KEYS, SET_KEYS);
            String setId = slug(set, "id");
            if (!setIds.add(setId)) throw invalid("Duplicate atlas set");
            text(set, "label", 48, LABEL);
            bool(set, "defaultHidden");
            bounded(set, "sorting", 0, 1_000);
            JsonArray markers = array(set, "markers", MAX_SET_MARKERS, 0);
            Set<String> markerIds = new LinkedHashSet<>();
            for (int position = 0; position < markers.size(); position++) {
                if (!markerIds.add(validateMarker(markers.get(position), "marker"))) {
                    throw invalid("Duplicate atlas marker");
                }
            }
            total += markers.size();
        }
        if (total > MAX_MARKERS) throw new AtlasException("LIMIT", "Too many atlas markers");
        return new Parsed(world, revision, sets.size(), total);
    }

    private static String validateMarker(JsonElement element, String path) throws AtlasException {
        if (element == null || !element.isJsonObject()) throw invalid(path + " must be an object");
        JsonObject marker = element.getAsJsonObject();
        String type = plain(marker, "type", 8, false);
        switch (type) {
            case "poi" -> {
                object(marker, path, POI_KEYS, Set.of("type", "id", "label", "position", "icon"));
                JsonArray position = tuple(marker, "position", 3);
                coordinate(position.get(0));
                bounded(position.get(1), "position", -2_048, 2_048);
                coordinate(position.get(2));
                if (!ICONS.contains(plain(marker, "icon", 16, false))) throw invalid("Unknown icon");
            }
            case "area" -> {
                object(marker, path, AREA_KEYS, Set.of(
                        "type", "id", "label", "points", "minY", "maxY", "color", "opacity", "extrude"));
                JsonArray points = array(marker, "points", 48, 3);
                for (JsonElement point : points) {
                    JsonArray pair = tuple(point, "point", 2);
                    coordinate(pair.get(0));
                    coordinate(pair.get(1));
                }
                int min = bounded(marker, "minY", -2_048, 2_048);
                int max = bounded(marker, "maxY", -2_048, 2_048);
                if (min > max) throw invalid("Area minimum exceeds its maximum");
                color(marker);
                double opacity = decimal(marker, "opacity");
                if (!(opacity >= 0.05 && opacity <= 0.9)) throw invalid("opacity out of range");
                bool(marker, "extrude");
            }
            case "line" -> {
                object(marker, path, LINE_KEYS, Set.of("type", "id", "label", "points", "color", "width"));
                JsonArray points = array(marker, "points", 64, 2);
                for (JsonElement point : points) {
                    JsonArray triple = tuple(point, "point", 3);
                    coordinate(triple.get(0));
                    bounded(triple.get(1), "point", -2_048, 2_048);
                    coordinate(triple.get(2));
                }
                color(marker);
                bounded(marker, "width", 1, 8);
            }
            default -> throw invalid("Unknown marker type");
        }
        text(marker, "label", 80, LABEL);
        if (marker.has("detail")) validateDetail(marker.get("detail"));
        return slug(marker, "id");
    }

    private static void validateDetail(JsonElement element) throws AtlasException {
        JsonObject detail = object(element, "detail", DETAIL_KEYS, Set.of("title", "rows"));
        text(detail, "title", 80, LABEL);
        JsonArray rows = array(detail, "rows", 12, 0);
        for (JsonElement row : rows) {
            JsonArray pair = tuple(row, "row", 2);
            textOf(pair.get(0), 32, ROW_KEY);
            textOf(pair.get(1), 200, LINE);
        }
        if (detail.has("body")) text(detail, "body", 1_200, BODY);
    }

    /** Marker sets in the JSON shape BlueMap's own MarkerGson reads, one entry per atlas set. */
    static Map<String, JsonObject> markerSets(JsonObject document, Function<String, String> icons) {
        Map<String, JsonObject> result = new LinkedHashMap<>();
        for (JsonElement setElement : document.getAsJsonArray("sets")) {
            JsonObject set = setElement.getAsJsonObject();
            JsonArray markers = set.getAsJsonArray("markers");
            boolean listed = markers.size() <= LISTED_LIMIT;
            JsonObject out = new JsonObject();
            out.addProperty("label", set.get("label").getAsString().trim());
            out.addProperty("toggleable", true);
            out.addProperty("defaultHidden", set.get("defaultHidden").getAsBoolean());
            out.addProperty("sorting", set.get("sorting").getAsInt());
            JsonObject entries = new JsonObject();
            for (JsonElement markerElement : markers) {
                JsonObject marker = markerElement.getAsJsonObject();
                entries.add(marker.get("id").getAsString(), marker(marker, icons, listed));
            }
            out.add("markers", entries);
            result.put(set.get("id").getAsString(), out);
        }
        return result;
    }

    private static JsonObject marker(JsonObject source, Function<String, String> icons, boolean listed) {
        String type = source.get("type").getAsString();
        String label = source.get("label").getAsString().trim();
        JsonObject out = new JsonObject();
        out.addProperty("label", label);
        out.addProperty("sorting", 0);
        out.addProperty("listed", listed);
        out.addProperty("minDistance", 0D);
        out.addProperty("maxDistance", VISIBLE_DISTANCE);
        out.addProperty("detail", source.has("detail") ? html(source.getAsJsonObject("detail"))
                : "<div class=\"festas-atlas\"><b>" + escape(label) + "</b></div>");
        switch (type) {
            case "poi" -> {
                JsonArray at = source.getAsJsonArray("position");
                out.addProperty("type", "poi");
                out.add("position", point(at.get(0).getAsInt() + 0.5, at.get(1).getAsInt(), at.get(2).getAsInt() + 0.5));
                String icon = icons.apply(source.get("icon").getAsString());
                if (icon != null) {
                    out.addProperty("icon", icon);
                    JsonObject anchor = new JsonObject();
                    anchor.addProperty("x", 16);
                    anchor.addProperty("y", 16);
                    out.add("anchor", anchor);
                }
                out.add("classes", new JsonArray());
            }
            case "area" -> {
                boolean extrude = source.get("extrude").getAsBoolean();
                int minY = source.get("minY").getAsInt();
                int maxY = Math.max(source.get("maxY").getAsInt(), minY + 1);
                JsonArray shape = new JsonArray();
                double sumX = 0;
                double sumZ = 0;
                JsonArray points = source.getAsJsonArray("points");
                for (JsonElement element : points) {
                    JsonArray pair = element.getAsJsonArray();
                    JsonObject vertex = new JsonObject();
                    vertex.addProperty("x", pair.get(0).getAsInt());
                    vertex.addProperty("z", pair.get(1).getAsInt());
                    shape.add(vertex);
                    sumX += pair.get(0).getAsInt();
                    sumZ += pair.get(1).getAsInt();
                }
                out.addProperty("type", extrude ? "extrude" : "shape");
                out.add("position", point(sumX / points.size(), extrude ? (minY + maxY) / 2D : minY, sumZ / points.size()));
                out.add("shape", shape);
                out.add("holes", new JsonArray());
                if (extrude) {
                    out.addProperty("shapeMinY", (double) minY);
                    out.addProperty("shapeMaxY", (double) maxY);
                } else {
                    out.addProperty("shapeY", (double) minY);
                }
                out.addProperty("depthTest", extrude);
                out.addProperty("lineWidth", 2);
                String color = source.get("color").getAsString();
                out.add("lineColor", rgba(color, 0.9));
                out.add("fillColor", rgba(color, source.get("opacity").getAsDouble()));
                out.addProperty("newTab", false);
            }
            default -> {
                JsonArray line = new JsonArray();
                double sumX = 0;
                double sumY = 0;
                double sumZ = 0;
                JsonArray points = source.getAsJsonArray("points");
                for (JsonElement element : points) {
                    JsonArray triple = element.getAsJsonArray();
                    line.add(point(triple.get(0).getAsInt() + 0.5, triple.get(1).getAsInt() + 0.5,
                            triple.get(2).getAsInt() + 0.5));
                    sumX += triple.get(0).getAsInt() + 0.5;
                    sumY += triple.get(1).getAsInt() + 0.5;
                    sumZ += triple.get(2).getAsInt() + 0.5;
                }
                out.addProperty("type", "line");
                out.add("position", point(sumX / points.size(), sumY / points.size(), sumZ / points.size()));
                out.add("line", line);
                out.addProperty("depthTest", false);
                out.addProperty("lineWidth", source.get("width").getAsInt());
                out.add("lineColor", rgba(source.get("color").getAsString(), 0.95));
                out.addProperty("newTab", false);
            }
        }
        return out;
    }

    private static JsonObject point(double x, double y, double z) {
        JsonObject point = new JsonObject();
        point.addProperty("x", x);
        point.addProperty("y", y);
        point.addProperty("z", z);
        return point;
    }

    private static JsonObject rgba(String hex, double alpha) {
        JsonObject color = new JsonObject();
        color.addProperty("r", Integer.parseInt(hex.substring(1, 3), 16));
        color.addProperty("g", Integer.parseInt(hex.substring(3, 5), 16));
        color.addProperty("b", Integer.parseInt(hex.substring(5, 7), 16));
        color.addProperty("a", alpha);
        return color;
    }

    /** The popup is HTML, so every value from the document is escaped here regardless of what the sender promised. */
    static String html(JsonObject detail) {
        StringBuilder html = new StringBuilder("<div class=\"festas-atlas\"><b>")
                .append(escape(detail.get("title").getAsString().trim())).append("</b>");
        JsonArray rows = detail.getAsJsonArray("rows");
        if (!rows.isEmpty()) {
            html.append("<table>");
            for (JsonElement row : rows) {
                JsonArray pair = row.getAsJsonArray();
                html.append("<tr><td><b>").append(escape(pair.get(0).getAsString().trim())).append("</b></td><td>")
                        .append(escape(pair.get(1).getAsString().trim())).append("</td></tr>");
            }
            html.append("</table>");
        }
        if (detail.has("body")) html.append("<p>").append(escape(detail.get("body").getAsString().trim())).append("</p>");
        return html.append("</div>").toString();
    }

    static String escape(String value) {
        StringBuilder escaped = new StringBuilder(value.length() + 16);
        for (int index = 0; index < value.length(); index++) {
            char c = value.charAt(index);
            switch (c) {
                case '&' -> escaped.append("&amp;");
                case '<' -> escaped.append("&lt;");
                case '>' -> escaped.append("&gt;");
                case '"' -> escaped.append("&quot;");
                case '\'' -> escaped.append("&#39;");
                default -> escaped.append(c);
            }
        }
        return escaped.toString();
    }

    private static AtlasException invalid(String message) {
        return new AtlasException("INTERNAL", "Invalid atlas document: " + message);
    }

    private static JsonObject object(JsonElement element, String path, Set<String> allowed, Set<String> required)
            throws AtlasException {
        if (element == null || !element.isJsonObject()) throw invalid(path + " must be an object");
        JsonObject object = element.getAsJsonObject();
        for (String key : object.keySet()) if (!allowed.contains(key)) throw invalid(path + " has an unknown field");
        for (String key : required) if (!object.has(key)) throw invalid(path + " is missing a field");
        return object;
    }

    private static JsonArray array(JsonObject owner, String key, int max, int min) throws AtlasException {
        JsonElement element = owner.get(key);
        if (element == null || !element.isJsonArray()) throw invalid(key + " must be an array");
        JsonArray array = element.getAsJsonArray();
        if (array.size() > max) throw new AtlasException("LIMIT", key + " is too long");
        if (array.size() < min) throw invalid(key + " is too short");
        return array;
    }

    private static JsonArray tuple(JsonObject owner, String key, int length) throws AtlasException {
        return tuple(owner.get(key), key, length);
    }

    private static JsonArray tuple(JsonElement element, String name, int length) throws AtlasException {
        if (element == null || !element.isJsonArray() || element.getAsJsonArray().size() != length) {
            throw invalid(name + " must have " + length + " entries");
        }
        return element.getAsJsonArray();
    }

    private static String plain(JsonObject owner, String key, int max, boolean allowEmpty) throws AtlasException {
        String value = textOf(owner.get(key), max, null);
        if (!allowEmpty && value.isEmpty()) throw invalid(key + " is empty");
        return value;
    }

    private static String slug(JsonObject owner, String key) throws AtlasException {
        String value = textOf(owner.get(key), 64, SLUG);
        if (value.isEmpty()) throw invalid(key + " is empty");
        return value;
    }

    /** Zod trims these fields before checking them, so the trimmed text is what must satisfy the pattern. */
    private static String text(JsonObject owner, String key, int max, Pattern pattern) throws AtlasException {
        return textOf(owner.get(key), max, pattern);
    }

    private static String textOf(JsonElement element, int max, Pattern pattern) throws AtlasException {
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw invalid("a text field is not a string");
        }
        String value = pattern == null || pattern == SLUG ? element.getAsString() : element.getAsString().trim();
        if (value.length() > max) throw new AtlasException("LIMIT", "A text field is too long");
        if (pattern != null && (value.isEmpty() || !pattern.matcher(value).matches())) {
            throw invalid("a text field has an unsupported character");
        }
        return value;
    }

    private static void color(JsonObject owner) throws AtlasException {
        if (!COLOR.matcher(textOf(owner.get("color"), 7, null)).matches()) throw invalid("color must be #rrggbb");
    }

    private static void bool(JsonObject owner, String key) throws AtlasException {
        JsonElement element = owner.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isBoolean()) {
            throw invalid(key + " must be a boolean");
        }
    }

    private static String integerText(JsonObject owner, String key, String name) throws AtlasException {
        return integerText(owner.get(key), name);
    }

    private static String integerText(JsonElement element, String name) throws AtlasException {
        if (element == null || !element.isJsonPrimitive()) throw invalid(name + " must be an integer");
        JsonPrimitive primitive = element.getAsJsonPrimitive();
        if (!primitive.isNumber() || !INTEGER.matcher(primitive.getAsString()).matches()) {
            throw invalid(name + " must be an integer");
        }
        return primitive.getAsString();
    }

    private static int bounded(JsonObject owner, String key, int min, int max) throws AtlasException {
        return bounded(owner.get(key), key, min, max);
    }

    private static int bounded(JsonElement element, String name, int min, int max) throws AtlasException {
        long value = Long.parseLong(integerText(element, name));
        if (value < min || value > max) throw invalid(name + " is out of range");
        return (int) value;
    }

    private static void coordinate(JsonElement element) throws AtlasException {
        bounded(element, "coordinate", -30_000_000, 30_000_000);
    }

    private static double decimal(JsonObject owner, String key) throws AtlasException {
        JsonElement element = owner.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw invalid(key + " must be a number");
        }
        double value = element.getAsDouble();
        if (!Double.isFinite(value)) throw invalid(key + " must be finite");
        return value;
    }
}
