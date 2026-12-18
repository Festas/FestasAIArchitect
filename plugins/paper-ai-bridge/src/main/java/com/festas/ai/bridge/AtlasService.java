package com.festas.ai.bridge;

import com.google.gson.JsonObject;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

import java.io.IOException;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Accepts the architect's atlas, keeps the last good copy on disk and mirrors it onto BlueMap when that
 * plugin is present. Display only: it reads and writes no block and needs no claim or build permission.
 */
final class AtlasService {
    private final JavaPlugin plugin;
    private final BridgeConfig config;
    private final AtlasStore store;
    private AtlasView view;
    private final TrailTracker trail = new TrailTracker();
    private BukkitTask sampler;

    AtlasService(JavaPlugin plugin, BridgeConfig config) {
        this.plugin = plugin;
        this.config = config;
        this.store = new AtlasStore(plugin.getDataFolder().toPath().resolve("atlas.json"));
    }

    void start() {
        if (!config.atlasEnabled()) return;
        view = createView();
        store.load().ifPresent(document -> {
            if (view == null) return;
            try {
                view.apply(document);
            } catch (RuntimeException | LinkageError exception) {
                plugin.getLogger().log(Level.WARNING, "The stored architect atlas could not be shown.", exception);
            }
        });
        plugin.getLogger().info("Architect atlas enabled; BlueMap " + (view == null ? "not found." : "found."));
        startTrail();
    }

    void stop() {
        if (sampler != null) sampler.cancel();
        if (view != null) view.close();
    }

    /** Only the configured architect account is ever read, once every five seconds, and only its position. */
    private void startTrail() {
        if (!config.atlasTrail() || view == null || config.claimBotId() == null) return;
        sampler = plugin.getServer().getScheduler().runTaskTimer(plugin, this::sampleTrail, 200L, 100L);
        plugin.getLogger().info("Architect trail enabled for the configured architect account only.");
    }

    private void sampleTrail() {
        Player architect = plugin.getServer().getPlayer(config.claimBotId());
        if (architect == null || !architect.isOnline()) return;
        Location at = architect.getLocation();
        if (at.getWorld() == null || !config.world().equals(at.getWorld().getName())) return;
        if (!trail.record(at.getWorld().getName(), at.getX(), at.getY(), at.getZ())) return;
        try {
            view.trail(TrailDocument.of(trail.world(), trail.snapshot()));
        } catch (RuntimeException | LinkageError exception) {
            plugin.getLogger().log(Level.WARNING, "The architect trail could not be shown on BlueMap.", exception);
        }
    }

    /** Throws an {@link AtlasException} whose code the atlas result schema accepts. */
    synchronized JsonObject handle(JsonObject request) throws AtlasException {
        if (!config.atlasEnabled()) throw new AtlasException("PAUSED", "Atlas publication is disabled");
        AtlasDocument.Parsed parsed = AtlasDocument.validate(request, true);
        if (!config.world().equals(parsed.world())) throw new AtlasException("BOUNDS", "Atlas world is not the bridge world");
        JsonObject document = request.deepCopy();
        document.remove("requestId");
        document.remove("deadline");
        document.remove("operation");
        try {
            store.save(document);
        } catch (IOException exception) {
            throw new AtlasException("INTERNAL", "Atlas could not be stored");
        }
        AtlasView.Applied applied = new AtlasView.Applied(false, 0);
        if (view != null) {
            try {
                applied = view.apply(document);
            } catch (RuntimeException | LinkageError exception) {
                plugin.getLogger().log(Level.WARNING, "The architect atlas could not be shown on BlueMap.", exception);
            }
        }
        JsonObject result = new JsonObject();
        result.addProperty("schemaVersion", 1);
        result.addProperty("requestId", request.get("requestId").getAsString());
        result.addProperty("status", "ok");
        result.addProperty("revision", parsed.revision());
        result.addProperty("bluemap", applied.active() ? "active" : "absent");
        result.addProperty("sets", parsed.sets());
        result.addProperty("markers", parsed.markers());
        result.addProperty("maps", applied.maps());
        result.add("error", com.google.gson.JsonNull.INSTANCE);
        return result;
    }

    private AtlasView createView() {
        Plugin blueMap = plugin.getServer().getPluginManager().getPlugin("BlueMap");
        if (blueMap == null || !blueMap.isEnabled()) return null;
        try {
            Class<?> type = Class.forName("com.festas.ai.bridge.BlueMapAtlasView", true, getClass().getClassLoader());
            Function<String, Object> worlds = name -> plugin.getServer().getWorld(name);
            Object created = type.getConstructor(Logger.class, Function.class).newInstance(plugin.getLogger(), worlds);
            return created instanceof AtlasView atlasView ? atlasView : null;
        } catch (ReflectiveOperationException | LinkageError | RuntimeException exception) {
            plugin.getLogger().log(Level.WARNING, "BlueMap is installed but its API is unavailable; the atlas is stored only.", exception);
            return null;
        }
    }
}
