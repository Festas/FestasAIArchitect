package com.festas.ai.bridge;

import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.entity.Player;

import java.util.UUID;

import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

/** Live Paper checks. Never retain these values between ticks. */
final class LiveProtection {
    private static final UUID BOT = UUID.fromString("a5261064-fa26-49b7-8059-e483c6378c23");
    private static final org.bukkit.NamespacedKey DEPOT = new org.bukkit.NamespacedKey("festasaibridge", "depot");

    static void markDepot(org.bukkit.event.block.BlockPlaceEvent event) {
        if (event.getPlayer().getUniqueId().equals(BOT) &&
                event.getBlockPlaced().getState() instanceof org.bukkit.block.Chest chest) {
            chest.getPersistentDataContainer().set(DEPOT, org.bukkit.persistence.PersistentDataType.STRING, BOT.toString());
            chest.update(false, false);
        }
    }

    record Bounds(double west, double east, double north, double south, int spawnX, int spawnZ, int radius) {
        boolean permits(int minX, int maxX, int minZ, int maxZ) {
            return minX >= west && maxX + 1.0 <= east && minZ >= north && maxZ + 1.0 <= south
                    && (minX > spawnX + radius || maxX < spawnX - radius
                    || minZ > spawnZ + radius || maxZ < spawnZ - radius);
        }
    }

    static Bounds bounds(World world, BridgeConfig config) {
        WorldBorder border = world.getWorldBorder();
        Location center = border.getCenter();
        double half = border.getSize() / 2;
        Location spawn = world.getSpawnLocation();
        return new Bounds(center.getX() - half, center.getX() + half, center.getZ() - half, center.getZ() + half,
                spawn.getBlockX(), spawn.getBlockZ(), Math.max(Bukkit.getSpawnRadius(), config.spawnProtectionRadius()));
    }

    /** The dedicated architect account. Operator status is refused unless the owner enabled build.allow-operator-bot. */
    static Player bot(World world, BridgeConfig config) {
        Player player = Bukkit.getPlayer(BOT);
        if (!BOT.equals(config.claimBotId()) || player == null || !player.isOnline() || !player.isValid()
                || player.isDead() || (player.isOp() && !config.allowOperatorBot())
                || player.getGameMode() != GameMode.SURVIVAL
                || player.getWorld() != world) return null;
        return player;
    }

    static boolean withinReach(Player bot, int x, int y, int z, int radius) {
        Location center = new Location(bot.getWorld(), x + 0.5, y + 0.5, z + 0.5);
        return bot.getLocation().distanceSquared(center) <= radius * radius;
    }

    static boolean supported(BridgeConfig config, ClaimProtectionService.Snapshot claims,
                             World world, int x, int y, int z) {
        return y > world.getMinHeight() && config.containsBuildZone(world.getName(), x, y - 1, z)
                && check(claims, world, x, y - 1, z) == Status.ALLOWED
                && world.getBlockAt(x, y - 1, z).isSolid();
    }

    /** Like hand placement: the new block needs a non-air, non-liquid neighbour on any face. */
    static boolean attached(World world, int x, int y, int z) {
        int[][] faces = {{0, -1, 0}, {0, 1, 0}, {1, 0, 0}, {-1, 0, 0}, {0, 0, 1}, {0, 0, -1}};
        for (int[] f : faces) {
            int ny = y + f[1];
            if (ny < world.getMinHeight() || ny >= world.getMaxHeight()) continue;
            var block = world.getBlockAt(x + f[0], ny, z + f[2]);
            if (!block.getType().isAir() && !block.isLiquid()) return true;
        }
        return false;
    }

    /** A player-owned storage, bed or sign: bulk builds keep one block of distance. The bot's own depot chest is exempt. */
    static boolean marker(org.bukkit.block.BlockState state) {
        String name = state.getType().name();
        if (name.equals("CHEST") && state instanceof org.bukkit.block.Chest chest &&
                BOT.toString().equals(chest.getPersistentDataContainer().get(DEPOT,
                        org.bukkit.persistence.PersistentDataType.STRING))) return false;
        return name.endsWith("CHEST") || name.endsWith("_BED") || name.endsWith("_SIGN")
                || name.equals("BARREL") || name.endsWith("SHULKER_BOX");
    }

    static Status check(ClaimProtectionService.Snapshot claims, World world, int x, int y, int z) {
        if (!world.isChunkLoaded(x >> 4, z >> 4)) return Status.UNKNOWN;
        Status claim = claims.check(world, x, y, z);
        if (claim != Status.ALLOWED) return claim;
        // No owner is assumed for existing markers. Also guard their immediate surroundings and support.
        for (int bx = x - 1; bx <= x + 1; bx++) {
            for (int bz = z - 1; bz <= z + 1; bz++) {
                if (!world.isChunkLoaded(bx >> 4, bz >> 4)) return Status.UNKNOWN;
                for (int by = Math.max(world.getMinHeight(), y - 1); by <= Math.min(world.getMaxHeight() - 1, y + 1); by++) {
                    var block = world.getBlockAt(bx, by, bz);
                    String name = block.getType().name();
                    if (name.equals("CHEST") && block.getState() instanceof org.bukkit.block.Chest chest &&
                            BOT.toString().equals(chest.getPersistentDataContainer().get(DEPOT,
                                    org.bukkit.persistence.PersistentDataType.STRING))) continue;
                    if (name.endsWith("CHEST") || name.endsWith("_BED") || name.endsWith("_SIGN")
                            || name.equals("BARREL") || name.endsWith("SHULKER_BOX")) return Status.PROTECTED;
                }
            }
        }
        return Status.ALLOWED;
    }
}
