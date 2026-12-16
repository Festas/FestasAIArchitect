package com.festas.ai.bridge;

import me.angeschossen.lands.api.LandsIntegration;
import me.angeschossen.lands.api.flags.type.Flags;
import me.angeschossen.lands.api.flags.type.RoleFlag;
import me.angeschossen.lands.api.land.Area;
import me.angeschossen.lands.api.land.LandWorld;
import me.angeschossen.lands.api.player.LandPlayer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

import static com.festas.ai.bridge.ClaimProtectionAdapter.ProtectionSystem;
import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

public final class LandsClaimProtectionAdapter implements ClaimProtectionAdapter {
    private static final Pattern SUPPORTED_VERSION =
            Pattern.compile("^v?8\\.1\\.\\d+(?:[-+][A-Za-z0-9._-]+)?$");
    private static final String PROVIDER_REVISION = "lands-api-v2/8.1.x";

    @FunctionalInterface
    interface BuildPermissionCheck {
        Boolean canBuild(UUID botId, World world, int x, int y, int z);
    }

    private final BuildPermissionCheck buildPermissionCheck;

    public LandsClaimProtectionAdapter(Plugin bridge, Plugin landsPlugin) {
        this(createLandsPermissionCheck(bridge, landsPlugin));
    }

    LandsClaimProtectionAdapter(BuildPermissionCheck buildPermissionCheck) {
        this.buildPermissionCheck = buildPermissionCheck;
    }

    @Override
    public int contractVersion() {
        return CONTRACT_VERSION;
    }

    @Override
    public ProtectionSystem protectionSystem() {
        return ProtectionSystem.LANDS;
    }

    @Override
    public boolean supportsPluginVersion(String installedVersion) {
        return installedVersion != null && SUPPORTED_VERSION.matcher(installedVersion).matches();
    }

    @Override
    public Status check(UUID botId, World world, int x, int y, int z) {
        if (botId == null || world == null) return Status.UNKNOWN;
        try {
            Boolean allowed = buildPermissionCheck.canBuild(botId, world, x, y, z);
            if (allowed == null) return Status.UNKNOWN;
            return allowed ? Status.ALLOWED : Status.PROTECTED;
        } catch (RuntimeException | LinkageError exception) {
            return Status.UNKNOWN;
        }
    }

    @Override
    public String revision() {
        return PROVIDER_REVISION;
    }

    private static Boolean checkLands(
            Plugin landsPlugin, LandsIntegration lands, AtomicBoolean fullyLoaded,
            UUID botId, World world, int x, int y, int z
    ) {
        if (landsPlugin == null || !landsPlugin.isEnabled()
                || !fullyLoaded.get() || !Bukkit.isPrimaryThread()) {
            return null;
        }

        LandWorld landWorld = lands.getWorld(world);
        if (landWorld == null) return null;
        if (!world.isChunkLoaded(x >> 4, z >> 4)) return null;

        RoleFlag placeFlag = Flags.BLOCK_PLACE;
        if (placeFlag == null) return null;

        Area area = landWorld.getArea(x, y, z);
        if (area != null) return area.hasRoleFlag(botId, placeFlag);

        LandPlayer landPlayer = lands.getLandPlayer(botId);
        if (landPlayer == null) return null;
        Location location = new Location(world, x, y, z);
        return landWorld.hasWildernessRoleFlag(landPlayer, location, placeFlag, false);
    }

    private static BuildPermissionCheck createLandsPermissionCheck(Plugin bridge, Plugin landsPlugin) {
        if (bridge == null || landsPlugin == null || !landsPlugin.isEnabled()) {
            return (botId, world, x, y, z) -> null;
        }
        LandsIntegration lands = LandsIntegration.of(bridge);
        AtomicBoolean fullyLoaded = new AtomicBoolean();
        lands.onLoad(() -> fullyLoaded.set(true));
        return (botId, world, x, y, z) ->
                checkLands(landsPlugin, lands, fullyLoaded, botId, world, x, y, z);
    }
}
