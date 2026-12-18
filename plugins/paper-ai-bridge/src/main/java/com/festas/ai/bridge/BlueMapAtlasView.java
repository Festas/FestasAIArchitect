package com.festas.ai.bridge;

import com.google.gson.JsonObject;
import de.bluecolored.bluemap.api.AssetStorage;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.BlueMapWorld;
import de.bluecolored.bluemap.api.gson.MarkerGson;
import de.bluecolored.bluemap.api.markers.MarkerSet;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Mirrors the architect's atlas onto every BlueMap map of one world as marker sets named
 * {@code festas-atlas-*}. BlueMap keeps API markers in memory, so the document is re-applied
 * whenever BlueMap (re)enables. Public and loaded by name so the plugin still starts without BlueMap.
 */
public final class BlueMapAtlasView implements AtlasView {
    static final String PREFIX = "festas-atlas-";
    /** Deliberately outside PREFIX, so publishing a new atlas never removes the trail as a stale set. */
    static final String TRAIL_SET = "festas-trail";
    private static final String[][] ICONS = {
            {"civilization", "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>"
                    + "<rect x='6' y='3' width='3' height='26' fill='#5a3d1e'/>"
                    + "<path d='M9 5h17l-5 6 5 6H9z' fill='#c0392b' stroke='#f4d03f' stroke-width='1.5'/></svg>"},
            {"landmark", "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>"
                    + "<path d='M9 29V12H7V6h4v3h3V6h4v3h3V6h4v6h-2v17z' fill='#d6d1c4' stroke='#4a4a4a' stroke-width='1.5'/>"
                    + "<path d='M14 29v-7a2 2 0 0 1 4 0v7z' fill='#4a4a4a'/></svg>"},
            {"chronicle", "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>"
                    + "<path d='M16 8c-3-2-7-2-11-1v17c4-1 8-1 11 1 3-2 7-2 11-1V7c-4-1-8-1-11 1z' fill='#f5e6b8' "
                    + "stroke='#7a4b1e' stroke-width='1.5'/><path d='M16 8v17' stroke='#7a4b1e' stroke-width='1.5'/></svg>"},
            {"ruin", "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>"
                    + "<path d='M6 29V14l4-3 3 3-2 4 2 3-1 8zM19 29l1-10 3-4 3 2v12z' fill='#8b9a7b' "
                    + "stroke='#3d4a33' stroke-width='1.5'/><path d='M4 29h24' stroke='#3d4a33' stroke-width='2'/></svg>"}
    };

    private final Logger logger;
    private final Function<String, Object> worlds;
    private final Consumer<BlueMapAPI> listener = this::onEnable;
    private JsonObject latest;
    private JsonObject trail;
    private String trailWorld;

    public BlueMapAtlasView(Logger logger, Function<String, Object> worlds) {
        this.logger = logger;
        this.worlds = worlds;
        BlueMapAPI.onEnable(listener);
    }

    /** Never holds this view's lock while asking BlueMap for its instance; BlueMap calls the listener under its own lock. */
    @Override
    public Applied apply(JsonObject document) {
        synchronized (this) {
            latest = document;
        }
        Optional<BlueMapAPI> api = BlueMapAPI.getInstance();
        return api.map(value -> new Applied(true, show(value))).orElseGet(() -> new Applied(false, 0));
    }

    @Override
    public Applied trail(JsonObject document) {
        synchronized (this) {
            trail = document;
        }
        Optional<BlueMapAPI> api = BlueMapAPI.getInstance();
        return api.map(value -> new Applied(true, showTrail(value))).orElseGet(() -> new Applied(false, 0));
    }

    @Override
    public void close() {
        BlueMapAPI.unregisterListener(listener);
    }

    private void onEnable(BlueMapAPI api) {
        try {
            show(api);
        } catch (RuntimeException exception) {
            logger.log(Level.WARNING, "The architect atlas could not be shown on BlueMap.", exception);
        }
        try {
            showTrail(api);
        } catch (RuntimeException exception) {
            logger.log(Level.WARNING, "The architect trail could not be shown on BlueMap.", exception);
        }
    }

    private synchronized int showTrail(BlueMapAPI api) {
        String name = trail == null ? trailWorld : trail.get("world").getAsString();
        if (name == null) return 0;
        Object handle = worlds.apply(name);
        Optional<BlueMapWorld> world = handle == null ? Optional.empty() : api.getWorld(handle);
        if (world.isEmpty()) return 0;
        JsonObject json = trail == null ? null : AtlasDocument.markerSets(trail, icon -> null).get(TrailDocument.SET);
        trailWorld = trail == null ? null : name;
        int shown = 0;
        for (BlueMapMap map : world.get().getMaps()) {
            try {
                if (json == null) map.getMarkerSets().remove(TRAIL_SET);
                else map.getMarkerSets().put(TRAIL_SET, MarkerGson.INSTANCE.fromJson(json, MarkerSet.class));
                shown++;
            } catch (RuntimeException exception) {
                logger.log(Level.WARNING, "The architect trail could not be applied to a BlueMap map.", exception);
            }
        }
        return shown;
    }

    private synchronized int show(BlueMapAPI api) {
        if (latest == null) return 0;
        Object handle = worlds.apply(latest.get("world").getAsString());
        Optional<BlueMapWorld> world = handle == null ? Optional.empty() : api.getWorld(handle);
        if (world.isEmpty()) return 0;
        int shown = 0;
        for (BlueMapMap map : world.get().getMaps()) {
            try {
                Map<String, String> icons = icons(map);
                Map<String, MarkerSet> fresh = new LinkedHashMap<>();
                for (Map.Entry<String, JsonObject> entry : AtlasDocument.markerSets(latest, icons::get).entrySet()) {
                    fresh.put(PREFIX + entry.getKey(), MarkerGson.INSTANCE.fromJson(entry.getValue(), MarkerSet.class));
                }
                map.getMarkerSets().keySet().removeIf(key -> key.startsWith(PREFIX) && !fresh.containsKey(key));
                map.getMarkerSets().putAll(fresh);
                shown++;
            } catch (RuntimeException exception) {
                logger.log(Level.WARNING, "The architect atlas could not be applied to a BlueMap map.", exception);
            }
        }
        return shown;
    }

    /** Small SVG icons live in the map's own asset storage; a missing icon falls back to BlueMap's default pin. */
    private Map<String, String> icons(BlueMapMap map) {
        Map<String, String> urls = new HashMap<>();
        AssetStorage storage = map.getAssetStorage();
        for (String[] icon : ICONS) {
            String name = PREFIX + icon[0] + ".svg";
            try (OutputStream out = storage.writeAsset(name)) {
                out.write(icon[1].getBytes(StandardCharsets.UTF_8));
                urls.put(icon[0], storage.getAssetUrl(name));
            } catch (IOException | RuntimeException exception) {
                logger.log(Level.FINE, "An atlas icon could not be stored.", exception);
            }
        }
        return urls;
    }
}
