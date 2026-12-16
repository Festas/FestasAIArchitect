package com.festas.ai.bridge;

import org.bukkit.World;

import java.util.UUID;

public interface ClaimProtectionAdapter {
    int CONTRACT_VERSION = 2;

    enum ProtectionSystem {
        LANDS("Lands"),
        WORLD_GUARD("WorldGuard"),
        GRIEF_PREVENTION("GriefPrevention"),
        HUSK_CLAIMS("HuskClaims"),
        TOWNY("Towny"),
        RESIDENCE("Residence"),
        GRIEF_DEFENDER("GriefDefender"),
        FACTIONS("Factions"),
        PLOT_SQUARED("PlotSquared"),
        PROTECTION_STONES("ProtectionStones");

        private final String pluginName;

        ProtectionSystem(String pluginName) {
            this.pluginName = pluginName;
        }

        public String pluginName() {
            return pluginName;
        }
    }

    enum Status {
        ALLOWED,
        PROTECTED,
        UNKNOWN
    }

    int contractVersion();

    ProtectionSystem protectionSystem();

    boolean supportsPluginVersion(String installedVersion);

    Status check(UUID botId, World world, int x, int y, int z);

    String revision();
}
