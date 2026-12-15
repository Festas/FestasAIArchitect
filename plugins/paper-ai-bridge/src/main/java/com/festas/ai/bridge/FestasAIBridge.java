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

        ClaimProtectionAdapter configuredAdapter = getServer().getServicesManager().load(ClaimProtectionAdapter.class);
        ClaimProtectionAdapter adapter = configuredAdapter != null
                ? configuredAdapter
                : new BoundsOnlyClaimProtectionAdapter();
        if (configuredAdapter == null) {
            boolean protectionPluginPresent = java.util.List.of("WorldGuard", "GriefPrevention", "HuskClaims")
                    .stream().anyMatch(name -> getServer().getPluginManager().getPlugin(name) != null);
            if (config.claimsRequired() || protectionPluginPresent) {
                getLogger().warning("A required or installed claim system has no bridge adapter; claim statuses will be unknown.");
                adapter = new UnavailableClaimProtectionAdapter();
            } else {
                getLogger().warning("No claim plugin adapter registered; only settlement bounds are checked.");
            }
        }

        worker = new BridgeWorker(this, config, new SnapshotService(this, config, adapter));
        worker.start();
        getLogger().info("Read-only Paper snapshot bridge enabled for world '" + config.world() + "'.");
    }

    @Override
    public void onDisable() {
        if (worker != null) worker.stop();
    }

    private static final class UnavailableClaimProtectionAdapter implements ClaimProtectionAdapter {
        @Override
        public Status check(org.bukkit.World world, int x, int y, int z) {
            return Status.UNKNOWN;
        }

        @Override
        public String revision() {
            return "claims-unavailable";
        }
    }
}
