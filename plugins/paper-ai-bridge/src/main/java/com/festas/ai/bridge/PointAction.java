package com.festas.ai.bridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.Sign;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.sign.Side;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.BoundingBox;

import java.util.Set;

import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;
import static com.festas.ai.bridge.SnapshotService.SnapshotException;

record PointAction(String operation, String material, String[] lines) {
    record Result(String biome, boolean water, Status status, String revision) {}

    static PointAction parse(String operation, JsonObject request, BridgeConfig config) {
        if (!operation.equals("assist") && !operation.equals("inscribe")) {
            return new PointAction(operation, null, null);
        }
        String material = SnapshotService.requiredString(request, "material");
        if (!material.matches("minecraft:[a-z0-9_]+") || BuildRules.isMechanical(material)
                || !BuildRules.isAllowedState(material, Set.copyOf(config.allowedBuildMaterials()))) {
            throw new SnapshotException("BOUNDS", "Invalid point material");
        }
        if (operation.equals("assist")) {
            if (material.endsWith("_sign")) throw new SnapshotException("BOUNDS", "Use inscribe for signs");
            return new PointAction(operation, material, null);
        }
        if (!material.equals("minecraft:oak_sign") || !request.get("lines").isJsonArray()
                || request.getAsJsonArray("lines").size() != 4) {
            throw new SnapshotException("BOUNDS", "Invalid sign request");
        }
        String[] lines = new String[4];
        for (int i = 0; i < 4; i++) {
            JsonElement line = request.getAsJsonArray("lines").get(i);
            if (!line.isJsonPrimitive() || !line.getAsJsonPrimitive().isString() || !safeLine(line.getAsString())) {
                throw new SnapshotException("BOUNDS", "Invalid sign line");
            }
            lines[i] = line.getAsString();
        }
        return new PointAction(operation, material, lines);
    }

    static boolean safeLine(String text) {
        return text.matches("[A-Za-z0-9ÄÖÜäöüß .,:!?'()_-]{0,15}");
    }

    Result execute(BridgeConfig config, BuildService builds, ClaimProtectionService claims,
                   String worldName, int x, int y, int z, long deadline) {
        World world = Bukkit.getWorld(worldName);
        if (world == null || !world.isChunkLoaded(x >> 4, z >> 4)) {
            throw new SnapshotException("UNLOADED", "Point unavailable");
        }
        Player bot = LiveProtection.bot(world, config);
        if (bot == null || !config.buildEnabled() || builds.paused()) {
            throw new SnapshotException("CLAIMS_UNKNOWN", "Physical actions unavailable");
        }
        if (!(Bukkit.getTPS()[0] >= config.minimumTps())) throw new SnapshotException("LIMIT", "Low TPS");
        if (!config.containsBuildZone(worldName, x, y, z) || y < world.getMinHeight() || y >= world.getMaxHeight()
                || !LiveProtection.bounds(world, config).permits(x, x, z, z)) {
            throw new SnapshotException("BOUNDS", "Point outside permitted bounds");
        }
        if (operation.equals("relocate")) {
            Location from = bot.getLocation();
            double dx = from.getX() - (x + 0.5), dz = from.getZ() - (z + 0.5);
            if (dx * dx + dz * dz > (double) RELOCATE_RANGE * RELOCATE_RANGE) {
                throw new SnapshotException("BOUNDS", "Relocation too far");
            }
        } else if (!operation.equals("action_claim")) {
            int range = operation.equals("frontier") ? 4 : 6;
            if (!LiveProtection.withinReach(bot, x, y, z, range)) {
                throw new SnapshotException("BOUNDS", "Bot outside point range");
            }
        }
        ClaimProtectionService.Snapshot snapshot = claims.snapshot();
        Status status = LiveProtection.check(snapshot, world, x, y, z);
        if (status == Status.UNKNOWN || !snapshot.revision().equals(claims.revision())
                || (!operation.equals("action_claim") && status != Status.ALLOWED)) {
            throw new SnapshotException("CLAIMS_UNKNOWN", "Point not authorized");
        }
        Block target = world.getBlockAt(x, y, z);
        if (operation.equals("relocate")) relocate(bot, world, target, deadline);
        String biome = world.getBiome(x, y, z).getKey().toString();
        if (material != null) {
            if (!target.getType().isAir() || !LiveProtection.supported(config, snapshot, world, x, y, z)) {
                throw new SnapshotException("BOUNDS", "Requires air above permitted solid support");
            }
            BoundingBox box = new BoundingBox(x, y, z, x + 1, y + 1, z + 1);
            if (world.getPlayers().stream().anyMatch(player -> box.overlaps(player.getBoundingBox()))) {
                throw new SnapshotException("BOUNDS", "Point occupied");
            }
            BlockData data = Bukkit.createBlockData(material);
            Material type = data.getMaterial();
            if (!type.isItem() || type.hasGravity() || !target.canPlace(data)) {
                throw new SnapshotException("BOUNDS", "Unsupported placement");
            }
            if (builds.paused() || !snapshot.revision().equals(claims.revision()) || !target.getType().isAir()
                    || System.currentTimeMillis() >= deadline) {
                throw new SnapshotException("TIMEOUT", "Placement authorization expired");
            }
            target.setBlockData(data, false);
            if (target.getType() != type) throw new SnapshotException("INTERNAL", "Placement failed");
            debit(bot, type);
            if (lines != null) {
                Sign sign = (Sign) target.getState();
                for (int i = 0; i < lines.length; i++) sign.getSide(Side.FRONT).line(i, Component.text(lines[i]));
                sign.setWaxed(true);
                if (!sign.update(false, false)) throw new SnapshotException("INTERNAL", "Sign changed");
            }
        }
        return new Result(biome, target.getType() == Material.WATER || target.getType() == Material.BUBBLE_COLUMN,
                status, snapshot.revision());
    }

    static final int RELOCATE_RANGE = 192;
    private static final Set<Material> HAZARDS = Set.of(Material.LAVA, Material.MAGMA_BLOCK, Material.CACTUS,
            Material.CAMPFIRE, Material.SOUL_CAMPFIRE, Material.FIRE, Material.SOUL_FIRE, Material.SWEET_BERRY_BUSH,
            Material.POWDER_SNOW, Material.POINTED_DRIPSTONE, Material.WITHER_ROSE, Material.WATER);

    /** Server-authoritative move of the bot to a safe stance inside the permitted, claim-checked zone. */
    static void relocate(Player bot, World world, Block feet, long deadline) {
        Block head = feet.getRelative(0, 1, 0);
        Block ground = feet.getRelative(0, -1, 0);
        if (!safeStance(feet.getType(), feet.isPassable(), head.getType(), head.isPassable(), ground.getType())) {
            throw new SnapshotException("BOUNDS", "Unsafe relocation stance");
        }
        if (System.currentTimeMillis() >= deadline) throw new SnapshotException("TIMEOUT", "Relocation expired");
        Location from = bot.getLocation();
        Location to = new Location(world, feet.getX() + 0.5, feet.getY(), feet.getZ() + 0.5, from.getYaw(), from.getPitch());
        bot.setFallDistance(0);
        if (!bot.teleport(to)) throw new SnapshotException("INTERNAL", "Relocation failed");
    }

    static boolean safeStance(Material feet, boolean feetPassable, Material head, boolean headPassable, Material ground) {
        return feetPassable && headPassable && ground.isSolid()
                && !HAZARDS.contains(feet) && !HAZARDS.contains(head) && !HAZARDS.contains(ground)
                && !feet.name().endsWith("_DOOR") && !feet.name().endsWith("_TRAPDOOR") && !feet.name().contains("PRESSURE_PLATE");
    }

    static void debit(Player bot, Material type) {
        int slot = bot.getInventory().first(type);
        if (slot < 0) return;
        ItemStack stack = bot.getInventory().getItem(slot);
        if (stack == null || stack.getType() != type) return;
        stack.setAmount(stack.getAmount() - 1);
        bot.getInventory().setItem(slot, stack.getAmount() == 0 ? null : stack);
    }
}
