package com.festas.ai.bridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.Lectern;
import org.bukkit.block.data.Levelled;
import org.bukkit.entity.Cow;
import org.bukkit.entity.Player;
import org.bukkit.entity.Sheep;
import org.bukkit.entity.Villager;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.BookMeta;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.BoundingBox;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import static com.festas.ai.bridge.BuildService.BuildException;
import static com.festas.ai.bridge.BuildService.array;
import static com.festas.ai.bridge.BuildService.requireKeys;
import static com.festas.ai.bridge.BuildService.string;
import static com.festas.ai.bridge.BuildService.vector;

/** A typed finish on an already built support. No arbitrary block data, inventory targets or entity NBT. */
record LivingDetail(String kind, int x, int y, int z, String value, List<String> pages) {
    static LivingDetail parse(JsonObject input) throws BuildException {
        int[] p = vector(array(input, "position"));
        String kind = string(input, "kind");
        String value;
        List<String> pages = new ArrayList<>();
        switch (kind) {
            case "chronicle" -> {
                requireKeys(input, "kind", "position", "title", "pages");
                value = plain(string(input, "title"), 32);
                for (JsonElement page : array(input, "pages")) {
                    if (!page.isJsonPrimitive() || !page.getAsJsonPrimitive().isString() || pages.size() >= 8) {
                        throw new BuildException("DENIED", "Invalid chronicle page");
                    }
                    pages.add(plain(page.getAsString(), 240));
                }
                if (pages.isEmpty()) throw new BuildException("DENIED", "Empty chronicle");
            }
            case "biome" -> value = choice(input, "biome", Set.of("meadow", "cherry_grove", "flower_forest", "lush_caves"));
            case "resident" -> value = choice(input, "species", Set.of("sheep", "cow", "villager"));
            case "channel" -> value = choice(input, "fluid", Set.of("water", "lava"));
            default -> throw new BuildException("DENIED", "Unknown site detail");
        }
        return new LivingDetail(kind, p[0], p[1], p[2], value, List.copyOf(pages));
    }

    private static String plain(String text, int max) throws BuildException {
        if (text.isBlank() || text.length() > max || !text.matches("[\\p{L}\\p{N} .,:;!?'()_-]+")) {
            throw new BuildException("DENIED", "Invalid chronicle text");
        }
        return text;
    }

    private static String choice(JsonObject input, String key, Set<String> options) throws BuildException {
        requireKeys(input, "kind", "position", key);
        String text = string(input, key);
        if (!options.contains(text)) throw new BuildException("DENIED", "Unsupported site detail");
        return text;
    }

    boolean apply(World world, BridgeConfig config, ClaimProtectionService.Snapshot claims, OwnershipLedger ownership)
            throws BuildException {
        Player bot = LiveProtection.bot(world, config);
        if (bot == null || !LiveProtection.withinReach(bot, x, y, z, config.buildReach())) {
            throw new BuildException("BOUNDS", "Detail outside build reach");
        }
        LiveProtection.Bounds border = LiveProtection.bounds(world, config);
        int left = x, right = x, low = y - 1, high = y + 1, front = z, back = z;
        if (kind.equals("biome")) {
            // Paper biomes are stored in aligned 4x4x4 cells. Authorize the whole cell, including at negative X/Z.
            left = x & ~3; right = left + 3;
            front = z & ~3; back = front + 3;
            low = Math.min(low, y & ~3); high = (y & ~3) + 3;
        } else if (kind.equals("channel")) {
            left -= 2; right += 2; front--; back++;
        }
        if (low < world.getMinHeight() || high >= world.getMaxHeight() || !border.permits(left, right, front, back)) {
            throw new BuildException("BOUNDS", "Detail outside permitted area");
        }
        for (int a = left; a <= right; a++) for (int c = front; c <= back; c++) for (int b = low; b <= high; b++) {
            if (!config.containsBuildZone(world.getName(), a, b, c)
                    || LiveProtection.check(claims, world, a, b, c) != ClaimProtectionAdapter.Status.ALLOWED) {
                throw new BuildException("CLAIMS_UNKNOWN", "Detail requires an authorized, loaded site");
            }
        }
        Block target = world.getBlockAt(x, y, z);
        if (!ownership.isOwned(world.getName(), x, y - 1, z) || !target.getRelative(0, -1, 0).isSolid()) {
            throw new BuildException("CONFLICT", "Detail lacks an owned support");
        }
        if (kind.equals("biome")) {
            var biome = Registry.BIOME.get(NamespacedKey.minecraft(value));
            if (biome == null) throw new BuildException("DENIED", "Biome unavailable");
            if (biome.equals(world.getBiome(x, y, z))) return false;
            world.setBiome(x, y, z, biome);
            return true;
        }
        BoundingBox box = new BoundingBox(left, y, front, right + 1, y + 2, back + 1);
        if (world.getPlayers().stream().anyMatch(player -> box.overlaps(player.getBoundingBox()))) {
            throw new BuildException("PLAYER_PRESENT", "Detail site occupied");
        }
        if (kind.equals("channel")) return fillChannel(world, ownership);

        // Stable chunk-local receipts survive lost Redis replies, moving residents and server restarts.
        var receipts = target.getChunk().getPersistentDataContainer();
        NamespacedKey key = new NamespacedKey("festasaibridge", kind + "_" + (x & 15) + "_" + y + "_" + (z & 15));
        if (receipts.has(key, PersistentDataType.BYTE)) return false;
        if (!target.getType().isAir() || !target.getRelative(0, 1, 0).getType().isAir()) {
            throw new BuildException("CONFLICT", "Detail site changed");
        }
        if (kind.equals("chronicle")) placeBook(target);
        else {
            Location at = new Location(world, x + .5, y, z + .5);
            var resident = switch (value) {
                case "sheep" -> world.spawn(at, Sheep.class);
                case "cow" -> world.spawn(at, Cow.class);
                case "villager" -> world.spawn(at, Villager.class);
                default -> throw new BuildException("DENIED", "Unknown resident");
            };
            if (!resident.isValid()) throw new BuildException("DENIED", "Resident spawn cancelled");
        }
        receipts.set(key, PersistentDataType.BYTE, (byte) 1);
        return true;
    }

    private void placeBook(Block target) throws BuildException {
        ItemStack book = new ItemStack(Material.WRITTEN_BOOK);
        BookMeta meta = (BookMeta) book.getItemMeta();
        meta.title(Component.text(value));
        meta.author(Component.text("FestasArchitect"));
        meta.addPages(pages.stream().map(Component::text).toArray(Component[]::new));
        if (!book.setItemMeta(meta)) throw new BuildException("DENIED", "Chronicle could not be authored");
        target.setType(Material.LECTERN, false);
        Lectern lectern = (Lectern) target.getState();
        lectern.getSnapshotInventory().setItem(0, book);
        var data = (org.bukkit.block.data.type.Lectern) lectern.getBlockData();
        data.setHasBook(true);
        lectern.setBlockData(data);
        if (!lectern.update(false, false)) throw new BuildException("CONFLICT", "New lectern changed", "unknown");
    }

    /** Only three-cell, fully encased rills. Lava remains behind a glass viewing strip. */
    private boolean fillChannel(World world, OwnershipLedger ownership) throws BuildException {
        Material fluid = value.equals("water") ? Material.WATER : Material.LAVA;
        for (int dx = -2; dx <= 2; dx++) {
            if (Math.abs(dx) == 2) requireLining(world, ownership, x + dx, y, z, Material.STONE_BRICKS);
            else {
                requireLining(world, ownership, x + dx, y - 1, z, Material.STONE_BRICKS);
                requireLining(world, ownership, x + dx, y + 1, z, Material.GLASS);
                for (int dz : new int[] {-1, 1}) requireLining(world, ownership, x + dx, y, z + dz, Material.STONE_BRICKS);
                Material current = world.getBlockAt(x + dx, y, z).getType();
                if (!current.isAir() && current != fluid) throw new BuildException("CONFLICT", "Channel obstructed");
            }
        }
        boolean changed = false;
        for (int dx = -1; dx <= 1; dx++) {
            Block cell = world.getBlockAt(x + dx, y, z);
            if (cell.getType() == fluid) continue;
            Levelled data = (Levelled) fluid.createBlockData();
            data.setLevel(dx == 0 ? 0 : fluid == Material.WATER ? 1 : 2);
            cell.setBlockData(data, false);
            changed = true;
        }
        return changed;
    }

    private static void requireLining(World world, OwnershipLedger ownership, int x, int y, int z, Material expected)
            throws BuildException {
        if (!ownership.isOwned(world.getName(), x, y, z) || world.getBlockAt(x, y, z).getType() != expected) {
            throw new BuildException("CONFLICT", "Unsealed channel");
        }
    }
}
