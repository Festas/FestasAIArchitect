package com.festas.ai.bridge;

import com.flowpowered.math.vector.Vector2i;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import de.bluecolored.bluemap.api.AssetStorage;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.BlueMapWorld;
import de.bluecolored.bluemap.api.RenderManager;
import de.bluecolored.bluemap.api.WebApp;
import de.bluecolored.bluemap.api.gson.MarkerGson;
import de.bluecolored.bluemap.api.markers.ExtrudeMarker;
import de.bluecolored.bluemap.api.markers.LineMarker;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.POIMarker;
import de.bluecolored.bluemap.api.markers.ShapeMarker;
import de.bluecolored.bluemap.api.plugin.Plugin;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Predicate;
import java.util.logging.Logger;

/** Checks the atlas contract and the BlueMap mirror against BlueMap's real marker classes. */
public final class AtlasTest {
    private static final String REVISION = "a".repeat(64);
    private static final String REQUEST_ID = "6f1d3f0a-8b1e-4c52-9a41-3f6f5e2d7c10";

    public static void main(String[] args) throws Exception {
        acceptsTheContract();
        rejectsEverythingOutsideIt();
        emitsMarkersBlueMapReads();
        storeSurvivesCrashesAndCorruption();
        viewMirrorsOntoEveryMapAndReappliesOnReload();
        trackerFollowsOneWalkerAndForgetsTeleports();
        trailDocumentFollowsTheContract();
        viewDrawsTheTrailOutsideTheAtlasPrefix();
        System.out.println("AtlasTest passed");
    }

    private static void acceptsTheContract() throws Exception {
        AtlasDocument.Parsed parsed = AtlasDocument.validate(request(), true);
        check(parsed.world().equals("world") && parsed.sets() == 2 && parsed.markers() == 5
                && parsed.revision().equals(REVISION), "a valid request is accepted with its counts");
        JsonObject document = request();
        for (String key : List.of("requestId", "deadline", "operation")) document.remove(key);
        check(AtlasDocument.validate(document, false).markers() == 5, "a stored document has no request fields");
        reject(request(), true, "INTERNAL", r -> r.remove("deadline"), "the request needs a deadline");
        reject(document, false, "INTERNAL", d -> d.addProperty("operation", "atlas.publish"), "a stored document has no operation");
    }

    private static void rejectsEverythingOutsideIt() throws Exception {
        record Case(String name, String code, java.util.function.Consumer<JsonObject> change) {}
        List<Case> cases = List.of(
                new Case("unknown root field", "INTERNAL", d -> d.addProperty("extra", 1)),
                new Case("schema version", "INTERNAL", d -> d.addProperty("schemaVersion", 2)),
                new Case("uppercase revision", "INTERNAL", d -> d.addProperty("revision", "A".repeat(64))),
                new Case("short revision", "INTERNAL", d -> d.addProperty("revision", "abc")),
                new Case("uppercase request id", "INTERNAL", d -> d.addProperty("requestId", REQUEST_ID.toUpperCase())),
                new Case("operation", "INTERNAL", d -> d.addProperty("operation", "atlas.erase")),
                new Case("set slug", "INTERNAL", d -> set(d, 0).addProperty("id", "Regions")),
                new Case("duplicate set", "INTERNAL", d -> set(d, 1).addProperty("id", "regions")),
                new Case("set unknown field", "INTERNAL", d -> set(d, 0).addProperty("owner", "x")),
                new Case("sorting", "INTERNAL", d -> set(d, 0).addProperty("sorting", 1001)),
                new Case("markup in label", "INTERNAL", d -> marker(d, 0, 0).addProperty("label", "Hafen<script>")),
                new Case("ampersand in label", "INTERNAL", d -> marker(d, 0, 0).addProperty("label", "Hafen & Co")),
                new Case("quote in label", "INTERNAL", d -> marker(d, 0, 0).addProperty("label", "Der \"Hafen\"")),
                new Case("empty label", "INTERNAL", d -> marker(d, 0, 0).addProperty("label", "   ")),
                new Case("long label", "LIMIT", d -> marker(d, 0, 0).addProperty("label", "a".repeat(81))),
                new Case("duplicate marker", "INTERNAL", d -> marker(d, 0, 1).addProperty("id", "hafen")),
                new Case("unknown type", "INTERNAL", d -> marker(d, 0, 0).addProperty("type", "html")),
                new Case("poi icon", "INTERNAL", d -> marker(d, 0, 0).addProperty("icon", "skull")),
                new Case("poi position", "INTERNAL", d -> marker(d, 0, 0).add("position", JsonParser.parseString("[1,2]"))),
                new Case("fractional coordinate", "INTERNAL", d -> marker(d, 0, 0).add("position", JsonParser.parseString("[1.5,2,3]"))),
                new Case("coordinate range", "INTERNAL", d -> marker(d, 0, 0).add("position", JsonParser.parseString("[30000001,2,3]"))),
                new Case("exponent coordinate", "INTERNAL", d -> marker(d, 0, 0).add("position", JsonParser.parseString("[1e2,2,3]"))),
                new Case("string coordinate", "INTERNAL", d -> marker(d, 0, 0).add("position", JsonParser.parseString("[\"1\",2,3]"))),
                new Case("area with two points", "INTERNAL", d -> marker(d, 1, 0).add("points", JsonParser.parseString("[[0,0],[1,1]]"))),
                new Case("area minimum above maximum", "INTERNAL", d -> marker(d, 1, 0).addProperty("minY", 100)),
                new Case("area opacity high", "INTERNAL", d -> marker(d, 1, 0).addProperty("opacity", 0.95)),
                new Case("area opacity low", "INTERNAL", d -> marker(d, 1, 0).addProperty("opacity", 0.04)),
                new Case("area flag", "INTERNAL", d -> marker(d, 1, 0).addProperty("extrude", "yes")),
                new Case("colour", "INTERNAL", d -> marker(d, 1, 0).addProperty("color", "#FFAA00")),
                new Case("colour name", "INTERNAL", d -> marker(d, 1, 0).addProperty("color", "red")),
                new Case("line width", "INTERNAL", d -> marker(d, 0, 2).addProperty("width", 9)),
                new Case("line with one point", "INTERNAL", d -> marker(d, 0, 2).add("points", JsonParser.parseString("[[0,64,0]]"))),
                new Case("line height", "INTERNAL", d -> marker(d, 0, 2).add("points", JsonParser.parseString("[[0,9999,0],[1,64,1]]"))),
                new Case("unknown marker field", "INTERNAL", d -> marker(d, 0, 0).addProperty("html", "x")),
                new Case("markup in a row", "INTERNAL", d -> rows(d).add(JsonParser.parseString("[\"Titel\",\"<b>x</b>\"]"))),
                new Case("row key markup", "INTERNAL", d -> rows(d).add(JsonParser.parseString("[\"A&B\",\"x\"]"))),
                new Case("row of three", "INTERNAL", d -> rows(d).add(JsonParser.parseString("[\"a\",\"b\",\"c\"]"))),
                new Case("too many rows", "LIMIT", d -> {
                    for (int n = 0; n < 12; n++) rows(d).add(JsonParser.parseString("[\"Zeile\",\"x\"]"));
                }),
                new Case("body control character", "INTERNAL", d -> detail(d).addProperty("body", "Zeile\neins")),
                new Case("body markup", "INTERNAL", d -> detail(d).addProperty("body", "a > b")),
                new Case("detail field", "INTERNAL", d -> detail(d).addProperty("script", "x")),
                new Case("too many sets", "LIMIT", d -> {
                    JsonArray sets = d.getAsJsonArray("sets");
                    for (int n = 0; n < 7; n++) sets.add(emptySet("extra-" + n));
                }),
                new Case("too many markers in a set", "LIMIT", d -> set(d, 0).add("markers", markers(601))),
                new Case("too many markers overall", "LIMIT", d -> {
                    JsonArray sets = d.getAsJsonArray("sets");
                    while (sets.size() > 0) sets.remove(0);
                    for (int n = 0; n < 4; n++) {
                        JsonObject set = emptySet("set-" + n);
                        set.add("markers", markers(600));
                        sets.add(set);
                    }
                })
        );
        for (Case test : cases) reject(request(), true, test.code(), test.change(), test.name());
    }

    private static void emitsMarkersBlueMapReads() throws Exception {
        JsonObject document = request();
        Map<String, JsonObject> sets = AtlasDocument.markerSets(document, name -> "assets/" + name + ".svg");
        check(List.copyOf(sets.keySet()).equals(List.of("regions", "constructs")), "set order is kept");
        MarkerSet regions = MarkerGson.INSTANCE.fromJson(sets.get("regions"), MarkerSet.class);
        check(regions.getLabel().equals("Zivilisationen") && regions.isToggleable() && !regions.isDefaultHidden()
                && regions.getMarkers().size() == 3, "set metadata and size survive BlueMap's own reader");
        POIMarker poi = (POIMarker) regions.get("hafen");
        check(poi.getPosition().getX() == 100.5 && poi.getPosition().getY() == 70 && poi.getPosition().getZ() == -199.5,
                "a point of interest sits at the block centre");
        check("assets/civilization.svg".equals(poi.getIconAddress()) && poi.getAnchor().getX() == 16, "icons use the map's asset URL");
        String detail = poi.getDetail();
        check(detail.contains("<b>Hafenstadt</b>") && detail.contains("Tom &amp; &quot;Jerry&quot; &#39;x&#39;")
                && !detail.contains("\"Jerry\"") && detail.contains("<p>Ein alter Hafen.</p>"),
                "every value is HTML-escaped inside the popup: " + detail);
        ShapeMarker flat = (ShapeMarker) regions.get("gebiet");
        check(flat.getShape().getPointCount() == 4 && flat.getShapeY() == 64 && !flat.isDepthTestEnabled()
                && flat.getFillColor().getRed() == 255 && Math.abs(flat.getFillColor().getAlpha() - 0.25f) < 1e-6,
                "a flat area is a shape at its minimum height with the requested fill");
        LineMarker line = (LineMarker) regions.get("handel");
        check(line.getLine().getPointCount() == 2 && line.getLineWidth() == 3 && line.getLine().getPoint(0).getX() == 0.5,
                "a route is a polyline");
        ExtrudeMarker volume = (ExtrudeMarker) MarkerGson.INSTANCE.fromJson(sets.get("constructs"), MarkerSet.class).get("kirche");
        check(volume.getShapeMinY() == 64 && volume.getShapeMaxY() == 94 && volume.isDepthTestEnabled(), "an extruded area keeps its height");
        check(MarkerGson.INSTANCE.fromJson(sets.get("constructs"), MarkerSet.class).isDefaultHidden(),
                "a hidden set starts collapsed");
        JsonObject flatTop = request();
        marker(flatTop, 1, 0).addProperty("minY", 70);
        marker(flatTop, 1, 0).addProperty("maxY", 70);
        ExtrudeMarker thin = (ExtrudeMarker) MarkerGson.INSTANCE.fromJson(
                AtlasDocument.markerSets(flatTop, name -> null).get("constructs"), MarkerSet.class).get("kirche");
        check(thin.getShapeMaxY() > thin.getShapeMinY(), "a zero-height extrusion still has a volume");
        POIMarker plain = (POIMarker) MarkerGson.INSTANCE.fromJson(
                AtlasDocument.markerSets(document, name -> null).get("regions"), MarkerSet.class).get("hafen");
        check(plain.getIconAddress() == null || plain.getIconAddress().isEmpty() || plain.getIconAddress().startsWith("assets/"),
                "a missing icon falls back to the default pin");
    }

    private static void storeSurvivesCrashesAndCorruption() throws Exception {
        Path folder = Files.createTempDirectory("festas-atlas-store-");
        try {
            AtlasStore store = new AtlasStore(folder.resolve("nested").resolve("atlas.json"));
            check(store.load().isEmpty(), "nothing is stored at first");
            JsonObject document = request();
            for (String key : List.of("requestId", "deadline", "operation")) document.remove(key);
            store.save(document);
            check(store.load().orElseThrow().equals(document), "a saved atlas loads back unchanged");
            check(!Files.exists(folder.resolve("nested").resolve("atlas.json.tmp")), "no temporary file is left behind");
            document.getAsJsonArray("sets").get(0).getAsJsonObject().addProperty("label", "Neu");
            store.save(document);
            check(store.load().orElseThrow().equals(document), "a later save replaces the earlier one");
            Files.writeString(folder.resolve("nested").resolve("atlas.json"), "{\"half\":", StandardCharsets.UTF_8);
            check(store.load().isEmpty(), "a truncated file is ignored");
            Files.writeString(folder.resolve("nested").resolve("atlas.json"), request().toString(), StandardCharsets.UTF_8);
            check(store.load().isEmpty(), "a document that fails validation is never shown");
            Files.writeString(folder.resolve("nested").resolve("atlas.json"), "x".repeat(1_048_577), StandardCharsets.UTF_8);
            check(store.load().isEmpty(), "an oversized file is ignored");
        } finally {
            try (var paths = Files.walk(folder)) {
                for (Path path : paths.sorted(java.util.Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
            }
        }
    }

    private static void viewMirrorsOntoEveryMapAndReappliesOnReload() throws Exception {
        Logger logger = Logger.getLogger("atlas-test");
        BlueMapAtlasView view = new BlueMapAtlasView(logger, name -> name.equals("world") ? "bukkit-world" : null);
        JsonObject document = request();
        for (String key : List.of("requestId", "deadline", "operation")) document.remove(key);
        AtlasView.Applied absent = view.apply(document);
        check(!absent.active() && absent.maps() == 0, "without BlueMap the atlas is only remembered");

        FakeMap surface = new FakeMap("world");
        FakeMap architect = new FakeMap("architect");
        FakeWorld world = new FakeWorld(List.of(surface, architect));
        surface.markerSets.put("festas-atlas-vergangen", new MarkerSet("Alt"));
        surface.markerSets.put("fremd", new MarkerSet("Eines anderen Plugins"));
        FakeApi api = new FakeApi(world);
        check(api.register(), "BlueMap enables");
        for (FakeMap map : List.of(surface, architect)) {
            check(map.markerSets.keySet().containsAll(List.of("festas-atlas-regions", "festas-atlas-constructs")),
                    "every map of the world received the sets when BlueMap enabled");
            check(map.assets.containsKey("festas-atlas-civilization.svg") && map.assets.size() == 4,
                    "icons are written into the map's own asset storage");
        }
        check(!surface.markerSets.containsKey("festas-atlas-vergangen"), "a stale atlas set is removed");
        check(surface.markerSets.containsKey("fremd"), "another plugin's set is left alone");
        check(((POIMarker) surface.markerSets.get("festas-atlas-regions").get("hafen")).getIconAddress()
                .equals("assets/festas-atlas-civilization.svg"), "the icon points at the stored asset");

        JsonObject smaller = request();
        for (String key : List.of("requestId", "deadline", "operation")) smaller.remove(key);
        smaller.getAsJsonArray("sets").remove(1);
        AtlasView.Applied applied = view.apply(smaller);
        check(applied.active() && applied.maps() == 2, "a new atlas reports both maps");
        check(!surface.markerSets.containsKey("festas-atlas-constructs") && surface.markerSets.containsKey("fremd"),
                "a set dropped from the atlas disappears from the map");

        api.unregister();
        FakeMap reloaded = new FakeMap("world");
        FakeApi second = new FakeApi(new FakeWorld(List.of(reloaded)));
        check(second.register(), "BlueMap enables again after a reload");
        check(reloaded.markerSets.containsKey("festas-atlas-regions"), "a reload brings the last atlas back");
        check(view.apply(smaller).maps() == 1, "the new instance is used");

        view.close();
        second.unregister();
        FakeMap ignored = new FakeMap("world");
        FakeApi third = new FakeApi(new FakeWorld(List.of(ignored)));
        third.register();
        check(ignored.markerSets.isEmpty(), "a closed view no longer listens");
        third.unregister();

        BlueMapAtlasView wrongWorld = new BlueMapAtlasView(logger, name -> null);
        FakeMap other = new FakeMap("world");
        FakeApi fourth = new FakeApi(new FakeWorld(List.of(other)));
        fourth.register();
        check(wrongWorld.apply(document).maps() == 0 && other.markerSets.isEmpty(), "an unknown world shows nothing");
        wrongWorld.close();
        fourth.unregister();
    }

    private static void trackerFollowsOneWalkerAndForgetsTeleports() {
        TrailTracker tracker = new TrailTracker();
        check(!tracker.record(null, 0, 64, 0) && !tracker.record("world", Double.NaN, 64, 0)
                && !tracker.record("world", 0, Double.POSITIVE_INFINITY, 0), "nothing unusable is recorded");
        check(tracker.record("world", 0, 64, 0) && tracker.snapshot().size() == 1, "the first point starts the trail");
        check(!tracker.record("world", 0.5, 64, 0.5) && tracker.snapshot().size() == 1, "standing still adds nothing");
        check(tracker.record("world", 3, 64, 0) && tracker.snapshot().size() == 2, "a real step is added");
        tracker.snapshot().get(0)[0] = 999;
        check(tracker.snapshot().get(0)[0] == 0, "a snapshot is a copy");
        check(tracker.record("world", 3 + TrailTracker.MAX_JUMP + 1, 64, 0) && tracker.snapshot().size() == 1,
                "a teleport starts a new trail instead of drawing a road across the map");
        check(tracker.record("elsewhere", 0, 64, 0) && tracker.snapshot().size() == 1 && tracker.world().equals("elsewhere"),
                "another world starts a new trail");
        TrailTracker long_ = new TrailTracker();
        for (int step = 0; step < 400; step++) long_.record("world", step * 2.0, 64, 0);
        List<double[]> kept = long_.snapshot();
        check(kept.size() == TrailTracker.MAX_POINTS && kept.get(kept.size() - 1)[0] == 798 && kept.get(0)[0] == 798 - 2.0 * (TrailTracker.MAX_POINTS - 1),
                "the ring keeps the newest points and drops the oldest");
        long_.clear();
        check(long_.snapshot().isEmpty() && long_.world() == null, "clear forgets everything");
    }

    private static void trailDocumentFollowsTheContract() throws Exception {
        check(TrailDocument.of("world", List.of(new double[] {0, 64, 0})) == null, "one point is no line");
        List<double[]> path = new java.util.ArrayList<>();
        for (int n = 0; n < TrailTracker.MAX_POINTS; n++) path.add(new double[] {n * 2.5, 64 + (n % 5), -n * 1.7});
        for (List<double[]> sample : List.of(path.subList(0, 2), path.subList(0, 64), path.subList(0, 65), path)) {
            JsonObject document = TrailDocument.of("world", sample);
            AtlasDocument.Parsed parsed = AtlasDocument.validate(document, false);
            check(parsed.sets() == 1 && parsed.markers() == 1, "the trail is one set with one line: " + sample.size());
            JsonArray points = document.getAsJsonArray("sets").get(0).getAsJsonObject().getAsJsonArray("markers").get(0)
                    .getAsJsonObject().getAsJsonArray("points");
            check(points.size() >= 2 && points.size() <= TrailDocument.MAX_VERTICES, "at most 64 vertices: " + points.size());
            check(points.get(0).getAsJsonArray().get(0).getAsInt() == (int) Math.floor(sample.get(0)[0])
                    && points.get(points.size() - 1).getAsJsonArray().get(2).getAsInt() == (int) Math.floor(sample.get(sample.size() - 1)[2]),
                    "the line starts and ends where the walk did");
        }
        String text = TrailDocument.of("world", path).toString().toLowerCase();
        check(!text.contains("uuid") && !text.contains("player"), "no identifier of a person is in the document");
        Map<String, JsonObject> sets = AtlasDocument.markerSets(TrailDocument.of("world", path), icon -> null);
        LineMarker line = (LineMarker) MarkerGson.INSTANCE.fromJson(sets.get(TrailDocument.SET), MarkerSet.class).get("architekt");
        check(line.getLine().getPointCount() <= 64 && line.getLineWidth() == 3, "BlueMap reads the trail as a line");
    }

    private static void viewDrawsTheTrailOutsideTheAtlasPrefix() throws Exception {
        Logger logger = Logger.getLogger("trail-test");
        BlueMapAtlasView view = new BlueMapAtlasView(logger, name -> name.equals("world") ? "bukkit-world" : null);
        List<double[]> path = List.of(new double[] {0, 64, 0}, new double[] {5, 64, 3}, new double[] {9, 65, 8});
        AtlasView.Applied absent = view.trail(TrailDocument.of("world", path));
        check(!absent.active() && absent.maps() == 0, "without BlueMap the trail is only remembered");

        FakeMap surface = new FakeMap("world");
        FakeMap architect = new FakeMap("architect");
        surface.markerSets.put("fremd", new MarkerSet("Eines anderen Plugins"));
        FakeApi api = new FakeApi(new FakeWorld(List.of(surface, architect)));
        check(api.register(), "BlueMap enables");
        for (FakeMap map : List.of(surface, architect)) {
            check(map.markerSets.containsKey("festas-trail"), "the trail reaches every map when BlueMap enables");
        }
        check(((LineMarker) surface.markerSets.get("festas-trail").get("architekt")).getLine().getPointCount() == 3, "with its points");

        JsonObject document = request();
        for (String key : List.of("requestId", "deadline", "operation")) document.remove(key);
        check(view.apply(document).maps() == 2, "the atlas is applied");
        check(surface.markerSets.containsKey("festas-trail") && surface.markerSets.containsKey("festas-atlas-regions"),
                "publishing an atlas never removes the trail");
        check(view.trail(TrailDocument.of("world", path.subList(0, 2))).maps() == 2
                && ((LineMarker) surface.markerSets.get("festas-trail").get("architekt")).getLine().getPointCount() == 2,
                "a newer trail replaces the older one");
        check(view.trail(null).maps() == 2 && !surface.markerSets.containsKey("festas-trail")
                && !architect.markerSets.containsKey("festas-trail") && surface.markerSets.containsKey("fremd"),
                "removing the trail leaves other sets alone");

        view.trail(TrailDocument.of("world", path));
        api.unregister();
        FakeMap reloaded = new FakeMap("world");
        FakeApi second = new FakeApi(new FakeWorld(List.of(reloaded)));
        check(second.register() && reloaded.markerSets.containsKey("festas-trail"), "a reload brings the trail back");
        view.close();
        second.unregister();
        FakeMap ignored = new FakeMap("world");
        FakeApi third = new FakeApi(new FakeWorld(List.of(ignored)));
        third.register();
        check(ignored.markerSets.isEmpty(), "a closed view no longer listens");
        third.unregister();
    }

    private static JsonObject request() {
        return JsonParser.parseString("""
                {"schemaVersion":1,"world":"world","revision":"%s","requestId":"%s",
                 "deadline":"2026-01-01T00:00:00.000Z","operation":"atlas.publish",
                 "sets":[
                  {"id":"regions","label":"Zivilisationen","defaultHidden":false,"sorting":0,"markers":[
                   {"type":"poi","id":"hafen","label":"Hafenstadt","position":[100,70,-200],"icon":"civilization",
                    "detail":{"title":"Hafenstadt","rows":[["Kultur","Tom & \\"Jerry\\" 'x'"]],"body":"Ein alter Hafen."}},
                   {"type":"area","id":"gebiet","label":"Hafenland","points":[[0,0],[10,0],[10,10],[0,10]],
                    "minY":64,"maxY":64,"color":"#ff0000","opacity":0.25,"extrude":false},
                   {"type":"line","id":"handel","label":"Salzstrasse","points":[[0,64,0],[40,66,0]],"color":"#f0c040","width":3}
                  ]},
                  {"id":"constructs","label":"Bauten","defaultHidden":true,"sorting":1,"markers":[
                   {"type":"area","id":"kirche","label":"Kirche","points":[[0,0],[8,0],[8,8],[0,8]],
                    "minY":64,"maxY":94,"color":"#d9d9d9","opacity":0.4,"extrude":true,
                    "detail":{"title":"Kirche","rows":[["Wertung","8.5"]]}},
                   {"type":"poi","id":"ruine","label":"Ruine","position":[5,64,5],"icon":"ruin"}
                  ]}
                 ]}
                """.formatted(REVISION, REQUEST_ID)).getAsJsonObject();
    }

    private static JsonObject set(JsonObject document, int index) {
        return document.getAsJsonArray("sets").get(index).getAsJsonObject();
    }

    private static JsonObject marker(JsonObject document, int set, int index) {
        return set(document, set).getAsJsonArray("markers").get(index).getAsJsonObject();
    }

    private static JsonObject detail(JsonObject document) {
        return marker(document, 0, 0).getAsJsonObject("detail");
    }

    private static JsonArray rows(JsonObject document) {
        return detail(document).getAsJsonArray("rows");
    }

    private static JsonObject emptySet(String id) {
        JsonObject set = new JsonObject();
        set.addProperty("id", id);
        set.addProperty("label", "Leer");
        set.addProperty("defaultHidden", false);
        set.addProperty("sorting", 0);
        set.add("markers", new JsonArray());
        return set;
    }

    private static JsonArray markers(int count) {
        JsonArray markers = new JsonArray();
        for (int n = 0; n < count; n++) {
            JsonObject poi = new JsonObject();
            poi.addProperty("type", "poi");
            poi.addProperty("id", "m" + n);
            poi.addProperty("label", "Marke");
            poi.add("position", JsonParser.parseString("[" + n + ",64,0]"));
            poi.addProperty("icon", "landmark");
            markers.add(poi);
        }
        return markers;
    }

    private static void reject(JsonObject document, boolean request, String code,
                               java.util.function.Consumer<JsonObject> change, String name) {
        JsonObject copy = document.deepCopy();
        change.accept(copy);
        try {
            AtlasDocument.validate(copy, request);
        } catch (AtlasException exception) {
            check(exception.code().equals(code), name + " must fail with " + code + " but failed with " + exception.code());
            return;
        }
        throw new AssertionError(name + " must be rejected");
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static final class FakeApi extends BlueMapAPI {
        private final FakeWorld world;

        FakeApi(FakeWorld world) {
            this.world = world;
        }

        boolean register() throws Exception {
            return registerInstance(this);
        }

        void unregister() throws Exception {
            unregisterInstance(this);
        }

        @Override public RenderManager getRenderManager() { return null; }
        @Override public WebApp getWebApp() { return null; }
        @Override public Plugin getPlugin() { return null; }
        @Override public Collection<BlueMapMap> getMaps() { return world.getMaps(); }
        @Override public Collection<BlueMapWorld> getWorlds() { return List.of(world); }
        @Override public Optional<BlueMapWorld> getWorld(Object handle) {
            return "bukkit-world".equals(handle) ? Optional.of(world) : Optional.empty();
        }
        @Override public Optional<BlueMapMap> getMap(String id) { return Optional.empty(); }
        @Override public String getBlueMapVersion() { return "test"; }
    }

    private static final class FakeWorld implements BlueMapWorld {
        private final List<FakeMap> maps;

        FakeWorld(List<FakeMap> maps) {
            this.maps = maps;
            maps.forEach(map -> map.world = this);
        }

        @Override public String getId() { return "world"; }
        @Override public Path getSaveFolder() { return Path.of("world"); }
        @Override public Collection<BlueMapMap> getMaps() { return List.copyOf(maps); }
    }

    private static final class FakeMap implements BlueMapMap {
        private final String id;
        final Map<String, MarkerSet> markerSets = new ConcurrentHashMap<>();
        final Map<String, byte[]> assets = new ConcurrentHashMap<>();
        FakeWorld world;

        FakeMap(String id) {
            this.id = id;
        }

        @Override public String getId() { return id; }
        @Override public String getName() { return id; }
        @Override public BlueMapWorld getWorld() { return world; }
        @Override public Map<String, MarkerSet> getMarkerSets() { return markerSets; }
        @Override public Vector2i getTileSize() { return new Vector2i(32, 32); }
        @Override public Vector2i getTileOffset() { return Vector2i.ZERO; }
        @Override public void setFrozen(boolean frozen) {}
        @Override public boolean isFrozen() { return false; }
        @Override public void setTileFilter(Predicate<Vector2i> filter) {}
        @Override public Predicate<Vector2i> getTileFilter() { return tile -> true; }

        @Override public AssetStorage getAssetStorage() {
            return new AssetStorage() {
                @Override public OutputStream writeAsset(String name) {
                    return new ByteArrayOutputStream() {
                        @Override public void close() {
                            assets.put(name, toByteArray());
                        }
                    };
                }

                @Override public Optional<InputStream> readAsset(String name) {
                    return Optional.ofNullable(assets.get(name)).map(ByteArrayInputStream::new);
                }

                @Override public boolean assetExists(String name) { return assets.containsKey(name); }
                @Override public String getAssetUrl(String name) { return "assets/" + name; }
                @Override public void deleteAsset(String name) { assets.remove(name); }
            };
        }
    }
}
