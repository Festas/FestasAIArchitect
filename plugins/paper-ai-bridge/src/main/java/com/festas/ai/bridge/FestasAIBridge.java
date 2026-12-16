package com.festas.ai.bridge;

import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.List;

public final class FestasAIBridge extends JavaPlugin {
    private static final List<OptionalAdapter> OPTIONAL_ADAPTERS = List.of(
            new OptionalAdapter("Lands", "com.festas.ai.bridge.LandsClaimProtectionAdapter", true),
            new OptionalAdapter("WorldGuard", "com.festas.ai.bridge.WorldGuardClaimProtectionAdapter", false)
    );

    private BridgeWorker worker;
    private BuildService builds;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        final BridgeConfig config;
        try {
            config = BridgeConfig.load(getConfig());
        } catch (IllegalArgumentException exception) {
            getLogger().severe("Paper AI Bridge disabled: " + exception.getMessage());
            getServer().getPluginManager().disablePlugin(this);
            return;
        }

        registerClaimProtectionAdapters();
        ClaimProtectionService claimProtection = new ClaimProtectionService(this, config);
        builds = new BuildService(this, config, claimProtection);
        worker = new BridgeWorker(this, config, new SnapshotService(this, config, claimProtection), builds);
        if (getCommand("architect") == null) {
            getLogger().severe("Paper AI Bridge disabled: /architect command is not registered.");
            getServer().getPluginManager().disablePlugin(this);
            return;
        }
        getCommand("architect").setExecutor(new BuildAdminCommand(this, builds));
        worker.start();
        getLogger().info("Bounded Paper bridge enabled for world '" + config.world() + "'; build.apply="
                + config.buildEnabled() + ".");
    }

    @Override
    public void onDisable() {
        if (worker != null) worker.stop();
        if (builds != null) builds.stop();
    }

    private void registerClaimProtectionAdapters() {
        for (OptionalAdapter optionalAdapter : OPTIONAL_ADAPTERS) {
            Plugin protectionPlugin = getServer().getPluginManager().getPlugin(optionalAdapter.pluginName());
            if (protectionPlugin == null || !protectionPlugin.isEnabled()) continue;
            try {
                Class<?> providerClass = Class.forName(
                        optionalAdapter.className(), true, getClass().getClassLoader()
                );
                Object provider = optionalAdapter.hasBridgeArgument()
                        ? providerClass.getConstructor(Plugin.class, Plugin.class).newInstance(this, protectionPlugin)
                        : providerClass.getConstructor(Plugin.class).newInstance(protectionPlugin);
                if (provider instanceof ClaimProtectionAdapter adapter) {
                    getServer().getServicesManager().register(
                            ClaimProtectionAdapter.class, adapter, this, ServicePriority.Normal
                    );
                }
            } catch (ReflectiveOperationException | LinkageError | RuntimeException exception) {
                getLogger().warning("Claim provider unavailable for " + optionalAdapter.pluginName()
                        + "; protection checks will remain unknown.");
            }
        }
    }

    private record OptionalAdapter(String pluginName, String className, boolean hasBridgeArgument) {}
}
