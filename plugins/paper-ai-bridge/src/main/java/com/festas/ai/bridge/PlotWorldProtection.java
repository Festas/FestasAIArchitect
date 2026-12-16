package com.festas.ai.bridge;

import org.bukkit.World;
import org.bukkit.plugin.Plugin;
import java.lang.reflect.Method;
import java.util.UUID;

/** PlotSquared also loads on the survival backend, but manages separate plot worlds. */
public final class PlotWorldProtection implements ClaimProtectionAdapter {
    private final Plugin plugin;
    private final Object core;
    private final Method manager;
    private final Method hasArea;

    public PlotWorldProtection(Plugin plugin) throws ReflectiveOperationException {
        this.plugin = plugin;
        Class<?> api = Class.forName("com.plotsquared.core.PlotSquared", true, plugin.getClass().getClassLoader());
        core = api.getMethod("get").invoke(null);
        manager = api.getMethod("getPlotAreaManager");
        hasArea = manager.getReturnType().getMethod("hasPlotArea", String.class);
    }

    public int contractVersion() { return CONTRACT_VERSION; }
    public ProtectionSystem protectionSystem() { return ProtectionSystem.PLOT_SQUARED; }
    public boolean supportsPluginVersion(String version) { return version != null && !version.isBlank(); }
    public String revision() { return "plot-world-v1"; }
    public Status check(UUID bot, World world, int x, int y, int z) {
        if (!plugin.isEnabled() || world == null || bot == null) return Status.UNKNOWN;
        try {
            Object areas = manager.invoke(core);
            if (areas == null) return Status.UNKNOWN;
            return Boolean.FALSE.equals(hasArea.invoke(areas, world.getName())) ? Status.ALLOWED : Status.PROTECTED;
        } catch (ReflectiveOperationException | RuntimeException exception) {
            return Status.UNKNOWN;
        }
    }
}
