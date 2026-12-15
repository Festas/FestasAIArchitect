package com.festas.ai.bridge;

import org.bukkit.plugin.java.JavaPlugin;

public final class FestasAIBridge extends JavaPlugin {
    private BridgeWorker worker;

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

        ClaimProtectionService claimProtection = new ClaimProtectionService(this, config);
        worker = new BridgeWorker(this, config, new SnapshotService(this, config, claimProtection));
        worker.start();
        getLogger().info("Read-only Paper snapshot bridge enabled for world '" + config.world() + "'.");
    }

    @Override
    public void onDisable() {
        if (worker != null) worker.stop();
    }
}
