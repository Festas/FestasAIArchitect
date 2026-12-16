package com.festas.ai.bridge;

import com.sk89q.worldedit.bukkit.BukkitAdapter;
import com.sk89q.worldguard.LocalPlayer;
import com.sk89q.worldguard.WorldGuard;
import com.sk89q.worldguard.bukkit.WorldGuardPlugin;
import com.sk89q.worldguard.protection.regions.RegionContainer;
import com.sk89q.worldguard.protection.managers.RegionManager;
import com.sk89q.worldguard.protection.regions.RegionQuery;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;

import java.util.UUID;
import java.util.regex.Pattern;

import static com.festas.ai.bridge.ClaimProtectionAdapter.ProtectionSystem;
import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

public final class WorldGuardClaimProtectionAdapter implements ClaimProtectionAdapter {
    private static final Pattern SUPPORTED_VERSION =
            Pattern.compile("^v?7\\.0\\.\\d+(?:\\+[A-Za-z0-9._-]+)?$");
    private static final String PROVIDER_REVISION = "worldguard-api-v2/7.0.x";

    @FunctionalInterface
    interface BuildPermissionCheck {
        Boolean canBuild(UUID botId, World world, int x, int y, int z);
    }

    private final BuildPermissionCheck buildPermissionCheck;

    public WorldGuardClaimProtectionAdapter(Plugin worldGuardPlugin) {
        this((botId, world, x, y, z) -> checkWorldGuard(worldGuardPlugin, botId, world, x, y, z));
    }

    WorldGuardClaimProtectionAdapter(BuildPermissionCheck buildPermissionCheck) {
        this.buildPermissionCheck = buildPermissionCheck;
    }

    @Override
    public int contractVersion() {
        return CONTRACT_VERSION;
    }

    @Override
    public ProtectionSystem protectionSystem() {
        return ProtectionSystem.WORLD_GUARD;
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

    private static Boolean checkWorldGuard(
            Plugin worldGuardPlugin, UUID botId, World world, int x, int y, int z
    ) {
        if (!(worldGuardPlugin instanceof WorldGuardPlugin plugin)
                || !plugin.isEnabled() || !Bukkit.isPrimaryThread()) {
            return null;
        }

        com.sk89q.worldedit.world.World adaptedWorld = BukkitAdapter.adapt(world);
        RegionContainer container = WorldGuard.getInstance().getPlatform().getRegionContainer();
        RegionManager manager = container.get(adaptedWorld);
        if (manager == null) return null;

        LocalPlayer localPlayer = plugin.wrapOfflinePlayer(Bukkit.getOfflinePlayer(botId));
        RegionQuery query = container.createQuery();
        Location location = new Location(world, x, y, z);
        return query.testBuild(BukkitAdapter.adapt(location), localPlayer);
    }
}
