package com.festas.ai.bridge;

import com.festas.ai.bridge.ClaimProtectionAdapter.Status;

import java.util.HashSet;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Set;

final class BuildRules {
    enum UndoDecision {
        RESTORE,
        SKIP,
        CONFLICT
    }

    private static final Set<String> FORBIDDEN = Set.of(
            "air", "cave_air", "void_air", "water", "lava", "flowing_water", "flowing_lava",
            "tnt", "spawner", "trial_spawner", "command_block", "chain_command_block",
            "repeating_command_block", "structure_block", "structure_void", "jigsaw",
            "bedrock", "barrier", "end_portal", "end_gateway", "nether_portal",
            "fire", "soul_fire", "end_crystal", "iron_door", "iron_trapdoor"
    );
    private static final Set<String> CONTAINERS = Set.of(
            "chest", "trapped_chest", "ender_chest", "barrel", "hopper", "furnace",
            "blast_furnace", "smoker", "dispenser", "dropper", "brewing_stand",
            "crafter", "lectern", "decorated_pot", "chiseled_bookshelf", "beacon"
    );

    private BuildRules() {}

    static long[] rotate(long x, long z, int rotation) {
        return switch (rotation) {
            case 0 -> new long[]{x, z};
            case 90 -> new long[]{-z, x};
            case 180 -> new long[]{-x, -z};
            case 270 -> new long[]{z, -x};
            default -> throw new IllegalArgumentException("Invalid build rotation");
        };
    }

    static boolean withinZone(BridgeConfig config, String world, int x, int y, int z) {
        return config.containsBuildZone(world, x, y, z);
    }

    static boolean claimAllowed(Status status) {
        return status == Status.ALLOWED;
    }

    static boolean hasUnknownClaim(Collection<Status> statuses) {
        return statuses.contains(Status.UNKNOWN);
    }

    static boolean allClaimsAllowed(Collection<Status> statuses) {
        return !statuses.isEmpty() && statuses.stream().allMatch(BuildRules::claimAllowed);
    }

    static UndoDecision undoDecision(String current, String before, String after) {
        if (before.equals(current)) return UndoDecision.SKIP;
        if (after.equals(current)) return UndoDecision.RESTORE;
        return UndoDecision.CONFLICT;
    }

    static long volume(List<int[]> positions) {
        if (positions.isEmpty()) return 0;
        int[] min = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
        int[] max = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
        for (int[] position : positions) {
            for (int axis = 0; axis < 3; axis += 1) {
                min[axis] = Math.min(min[axis], position[axis]);
                max[axis] = Math.max(max[axis], position[axis]);
            }
        }
        try {
            long x = Math.addExact(Math.subtractExact((long) max[0], min[0]), 1);
            long y = Math.addExact(Math.subtractExact((long) max[1], min[1]), 1);
            long z = Math.addExact(Math.subtractExact((long) max[2], min[2]), 1);
            return Math.multiplyExact(Math.multiplyExact(x, y), z);
        } catch (ArithmeticException exception) {
            return Long.MAX_VALUE;
        }
    }

    private static final List<String> MECHANICAL_SUFFIXES = List.of(
            "_button", "_pressure_plate", "_bed", "anvil", "_sign_post");
    private static final Set<String> MECHANICAL = Set.of(
            "lever", "repeater", "comparator", "note_block", "daylight_detector", "observer", "piston",
            "sticky_piston", "redstone_wire", "redstone_torch", "redstone_wall_torch", "tripwire_hook",
            "target", "crafting_table", "cartography_table", "fletching_table", "smithing_table",
            "loom", "stonecutter", "grindstone", "enchanting_table", "respawn_anchor", "cake",
            "jukebox", "command_block", "bell", "lodestone", "conduit", "cauldron", "composter");

    /** Redstone or mechanically interactive blocks; never placed even if misconfigured in the allowlist. */
    static boolean isMechanical(String material) {
        String name = material.startsWith("minecraft:") ? material.substring("minecraft:".length()) : material;
        return MECHANICAL.contains(name) || MECHANICAL_SUFFIXES.stream().anyMatch(name::endsWith);
    }

    static boolean isAllowedState(String state, Set<String> allowedMaterials) {
        if (state == null || state.length() > 256
                || !state.matches("[a-z0-9_.-]+:[a-z0-9_./-]+(?:\\[[a-z0-9_.,=-]+\\])?")) return false;
        String normalized = state.toLowerCase(Locale.ROOT);
        int bracket = normalized.indexOf('[');
        String material = bracket < 0 ? normalized : normalized.substring(0, bracket);
        int namespaceSeparator = material.indexOf(':');
        if (namespaceSeparator < 0 || !material.substring(0, namespaceSeparator).equals("minecraft")) return false;
        String name = material.substring(namespaceSeparator + 1);
        if (FORBIDDEN.contains(name) || CONTAINERS.contains(name) || name.endsWith("_shulker_box")) return false;
        if (normalized.contains("waterlogged=true")) return false;
        return allowedMaterials.contains(material);
    }

    static String materialOf(String state) {
        String normalized = state.toLowerCase(Locale.ROOT);
        int bracket = normalized.indexOf('[');
        return bracket < 0 ? normalized : normalized.substring(0, bracket);
    }

    static boolean isAir(String state) {
        String material = materialOf(state);
        return material.equals("minecraft:air") || material.equals("minecraft:cave_air")
                || material.equals("minecraft:void_air");
    }

    /** Natural terrain or vegetation that a build may overwrite; never containers or forbidden blocks. */
    static boolean isReplaceable(String currentState, Set<String> replaceable) {
        return currentState != null && replaceable.contains(materialOf(currentState));
    }

    private static final Set<String> WET_CONSTRUCTION = Set.of(
            "minecraft:stone_bricks", "minecraft:polished_andesite", "minecraft:spruce_planks",
            "minecraft:dark_oak_planks", "minecraft:spruce_log", "minecraft:cobblestone", "minecraft:sandstone");

    static boolean displacesWater(String current, String desired) {
        return materialOf(current).equals("minecraft:water") && WET_CONSTRUCTION.contains(materialOf(desired));
    }

    /**
     * Whether a non-air, non-identical current block may be overwritten. Natural terrain always qualifies;
     * a bridge-owned block qualifies only if its material is one the bridge could have placed. Callers pass
     * owned=false for block entities, non-empty containers or when replace-own-builds is disabled.
     */
    static boolean mayReplace(String current, Set<String> replaceable, boolean owned, Set<String> allowedMaterials) {
        if (current == null) return false;
        if (isReplaceable(current, replaceable)) return true;
        if (!owned || isAir(current)) return false;
        String material = materialOf(current);
        int separator = material.indexOf(':');
        String name = separator < 0 ? material : material.substring(separator + 1);
        if (FORBIDDEN.contains(name) || CONTAINERS.contains(name) || name.endsWith("_shulker_box")) return false;
        return allowedMaterials.contains(material);
    }

    static Set<String> normalizeReplaceableMaterials(List<String> configured) {
        Set<String> result = new HashSet<>();
        for (String material : configured) {
            if (material == null || !material.matches("minecraft:[a-z0-9_]+")) {
                throw new IllegalArgumentException("Invalid configured replaceable material");
            }
            String name = material.substring("minecraft:".length());
            if (FORBIDDEN.contains(name) || CONTAINERS.contains(name) || name.endsWith("_shulker_box")) {
                throw new IllegalArgumentException("Unsafe material in replaceable list");
            }
            result.add(material);
        }
        return Set.copyOf(result);
    }

    static Set<String> normalizeAllowedMaterials(List<String> configured) {
        Set<String> result = new HashSet<>();
        for (String material : configured) {
            if (material == null || !material.matches("minecraft:[a-z0-9_]+")) {
                throw new IllegalArgumentException("Invalid configured build material");
            }
            String name = material.substring("minecraft:".length());
            if (FORBIDDEN.contains(name) || CONTAINERS.contains(name) || name.endsWith("_shulker_box")) {
                throw new IllegalArgumentException("Unsafe material in build allowlist");
            }
            result.add(material);
        }
        if (result.isEmpty()) throw new IllegalArgumentException("Build material allowlist must not be empty");
        return Set.copyOf(result);
    }
}
