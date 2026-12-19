package com.festas.ai.bridge;

import java.io.IOException;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Bukkit-free core of the world.* request family: geometry, block classification, aggregation, region index and JSON packing. */
final class WorldMath {
    static final String OP_INDEX = "world.index";
    static final String OP_MACRO = "world.macro";
    static final String OP_COLUMNS = "world.columns";
    static final String OP_PREGEN = "world.pregen";
    static final String OP_UNKNOWN = "world.unknown";

    static final int NO_WATER = -32768;
    static final int MACRO_N = 16;
    static final int MACRO_CELL = 32;
    static final int MACRO_CELLS = MACRO_N * MACRO_N;
    static final int[] MACRO_OFFSETS = {2, 6, 10, 14};
    static final int MAX_COLUMNS = 16384;
    static final int MAX_SPAN = 1023;
    static final int MAX_CHUNKS = 256;
    static final int MAX_WAVE = 32;
    static final int MAX_REGIONS = 4096;
    static final int PROBE_RADIUS = 6;
    static final long MIN_REGION_BYTES = 8192L;
    static final int MAX_REGION_COORDINATE = 58_594;
    static final int MAX_COORDINATE = 30_000_000;
    static final int MAX_BORDER_HALF = 29_999_984;
    static final int MIN_PREGEN_RADIUS = 64;
    static final int MAX_PREGEN_RADIUS = 2048;
    static final long PREGEN_COOLDOWN_MS = 120_000L;
    static final int MAX_REPLY_BYTES = 900_000;
    static final int MAX_MESSAGE_CHARS = 200;

    static final int KIND_GROUND = 0;
    static final int KIND_AIR = 1;
    static final int KIND_WATER = 2;
    static final int KIND_GROWTH = 3;
    static final int KIND_MASK = 3;
    static final int FLAG_BUILT = 4;

    static final int GEN_MISSING = 0;
    static final int GEN_SAMPLED = 1;
    static final int GEN_PENDING = 2;

    private static final int MAX_LISTED_FILES = 100_000;
    private static final int MAX_ARRAY_VALUE = 255;
    private static final Set<String> ERROR_CODES = new HashSet<String>(
            Arrays.asList("BOUNDS", "LIMIT", "TIMEOUT", "UNLOADED", "PAUSED", "INTERNAL"));
    private static final Pattern REGION_FILE = Pattern.compile("^r\\.(0|-?[1-9][0-9]{0,5})\\.(0|-?[1-9][0-9]{0,5})\\.mca$");
    private static final Pattern WORLD_NAME = Pattern.compile("^[A-Za-z0-9_.-]{1,64}$");

    // Same pattern as GROWTH in packages/masterplan/src/terraform.ts, applied to the lower-case material name.
    private static final Pattern GROWTH = Pattern.compile(
            "(_log|_leaves|_wood|^short_grass|^tall_grass|^fern|^large_fern|^sunflower|^lilac|^rose_bush|^peony|^snow$|^azalea"
                    + "|^flowering_azalea|^sugar_cane|^cactus|^pumpkin|^melon|mushroom|^vine|^dead_bush|^moss_carpet|^pink_petals"
                    + "|^bush|^firefly_bush|^leaf_litter|dry_grass|^wildflowers|^glow_lichen|^mangrove_roots|^sweet_berry_bush"
                    + "|poppy|dandelion|orchid|allium|bluet|tulip|daisy|cornflower|lily_of_the_valley|^bamboo|^cocoa|^hanging_roots"
                    + "|^brown_mushroom|^red_mushroom)");
    // Growth the masterplan pattern misses; without it a lily pad or a crop would be taken for the ground.
    private static final Pattern EXTRA_GROWTH = Pattern.compile(
            "(_sapling$|^(lily_pad|sea_pickle|torchflower|wither_rose|pitcher_plant|pale_moss_carpet|pale_hanging_moss"
                    + "|open_eyeblossom|closed_eyeblossom|big_dripleaf|big_dripleaf_stem|small_dripleaf|spore_blossom"
                    + "|mangrove_propagule|wheat|carrots|potatoes|beetroots|attached_melon_stem|attached_pumpkin_stem"
                    + "|torchflower_crop|pitcher_crop|nether_wart|frogspawn)$)");
    private static final Set<String> WATERS = new HashSet<String>(Arrays.asList(
            "water", "bubble_column", "ice", "frosted_ice", "kelp", "kelp_plant", "seagrass", "tall_seagrass", "lava"));
    private static final Set<String> NATURAL = new HashSet<String>(Arrays.asList(
            "terracotta", "white_terracotta", "orange_terracotta", "yellow_terracotta", "brown_terracotta",
            "red_terracotta", "light_gray_terracotta", "moss_carpet", "pale_moss_carpet"));
    private static final Set<String> BUILT_NAMES = new HashSet<String>(Arrays.asList(
            "bricks", "cobblestone", "crafting_table", "crafter", "furnace", "blast_furnace", "smoker", "anvil", "chipped_anvil",
            "damaged_anvil", "smithing_table", "fletching_table", "cartography_table", "loom", "grindstone", "stonecutter",
            "brewing_stand", "composter", "lectern", "enchanting_table", "barrel", "chest", "trapped_chest", "ender_chest",
            "bookshelf", "beehive", "farmland", "dirt_path", "hay_block", "ladder", "scaffolding", "bell", "lodestone", "beacon",
            "conduit", "respawn_anchor", "decorated_pot", "packed_mud", "bamboo_mosaic", "bamboo_block", "sea_lantern",
            "carved_pumpkin", "jack_o_lantern", "slime_block", "honey_block", "honeycomb_block", "dried_kelp_block", "cake",
            "resin_block", "end_rod", "piston", "sticky_piston", "observer", "dropper", "dispenser", "hopper", "repeater",
            "comparator", "redstone_lamp", "redstone_wire", "daylight_detector", "lever", "tripwire_hook", "target", "tnt",
            "note_block", "jukebox", "wheat", "carrots", "potatoes", "beetroots", "melon_stem", "pumpkin_stem",
            "attached_melon_stem", "attached_pumpkin_stem", "torchflower_crop", "pitcher_crop", "nether_wart"));
    private static final Pattern BUILT_PATTERN = Pattern.compile(
            "_(planks|stairs|slab|fence|fence_gate|wall|door|trapdoor|bricks|tiles|wool|carpet|concrete|concrete_powder"
                    + "|terracotta|banner|bed|sign|button|pressure_plate|bars|pot|shelf|stained_glass|stained_glass_pane)$"
                    + "|(^|_)(cauldron|rail|lantern|torch|chain|campfire|candle|candle_cake|shulker_box|glass|glass_pane"
                    + "|lightning_rod)$"
                    + "|^(polished_|chiseled_|cut_|quartz_|purpur_|prismarine|dark_prismarine|potted_|waxed_|stripped_)"
                    + "|^smooth_(stone|sandstone|red_sandstone|quartz)$"
                    + "|^(iron|gold|diamond|emerald|lapis|coal|redstone|netherite)_block$");

    private WorldMath() {
    }

    static final class WorldException extends Exception {
        private static final long serialVersionUID = 1L;
        private final String code;

        WorldException(String code, String message) {
            super(message);
            this.code = code;
        }

        String code() {
            return code;
        }
    }

    // ---- request envelope ----

    static String operationOrUnknown(String raw) {
        if (OP_INDEX.equals(raw) || OP_MACRO.equals(raw) || OP_COLUMNS.equals(raw) || OP_PREGEN.equals(raw)) return raw;
        return OP_UNKNOWN;
    }

    static Set<String> requestKeys(String operation) {
        Set<String> keys = new HashSet<String>(Arrays.asList("schemaVersion", "requestId", "deadline", "operation", "world"));
        if (OP_MACRO.equals(operation)) {
            keys.addAll(Arrays.asList("rx", "rz"));
        } else if (OP_COLUMNS.equals(operation)) {
            keys.addAll(Arrays.asList("minX", "minZ", "maxX", "maxZ", "step"));
        } else if (OP_PREGEN.equals(operation)) {
            keys.addAll(Arrays.asList("x", "z", "radius"));
        }
        return keys;
    }

    static int exactInt(double value) throws WorldException {
        if (Double.isNaN(value) || Double.isInfinite(value) || value != Math.rint(value)
                || value < Integer.MIN_VALUE || value > Integer.MAX_VALUE) {
            throw new WorldException("INTERNAL", "Request contains an invalid integer");
        }
        return (int) value;
    }

    // ---- border and windows ----

    /** World border as a rectangle; size is the side length in blocks. */
    static final class Border {
        private final double minX;
        private final double maxX;
        private final double minZ;
        private final double maxZ;
        private final double size;

        Border(double centerX, double centerZ, double size) {
            this.size = size;
            this.minX = centerX - size / 2.0;
            this.maxX = centerX + size / 2.0;
            this.minZ = centerZ - size / 2.0;
            this.maxZ = centerZ + size / 2.0;
        }

        /** True when any part of the inclusive block rectangle lies inside the border. */
        boolean intersects(int blockMinX, int blockMinZ, int blockMaxX, int blockMaxZ) {
            return blockMaxX + 1.0 > minX && blockMinX < maxX && blockMaxZ + 1.0 > minZ && blockMinZ < maxZ;
        }

        boolean contains(int x, int z) {
            return intersects(x, z, x, z);
        }

        int halfSize() {
            long half = Math.round(size / 2.0);
            return (int) Math.max(0L, Math.min((long) MAX_BORDER_HALF, half));
        }
    }

    static void checkRegion(int rx, int rz, Border border) throws WorldException {
        if (Math.abs((long) rx) > MAX_REGION_COORDINATE || Math.abs((long) rz) > MAX_REGION_COORDINATE
                || !border.intersects(rx * 512, rz * 512, rx * 512 + 511, rz * 512 + 511)) {
            throw new WorldException("BOUNDS", "Region is outside the world border");
        }
    }

    static int macroChunkX(int rx, int cellX) {
        return rx * 32 + 2 * cellX + 1;
    }

    static int macroChunkZ(int rz, int cellZ) {
        return rz * 32 + 2 * cellZ + 1;
    }

    static void checkRadius(int radius) throws WorldException {
        if (radius < MIN_PREGEN_RADIUS || radius > MAX_PREGEN_RADIUS) {
            throw new WorldException("LIMIT", "Radius must be between 64 and 2048");
        }
    }

    /** Output grid of a world.columns request: column (i, j) is the block (minX + i * step, minZ + j * step). */
    static final class ColumnWindow {
        final int minX;
        final int minZ;
        final int step;
        final int width;
        final int depth;
        final int minChunkX;
        final int minChunkZ;
        final int chunksX;
        final int chunksZ;

        private ColumnWindow(int minX, int minZ, int step, int width, int depth,
                int minChunkX, int minChunkZ, int chunksX, int chunksZ) {
            this.minX = minX;
            this.minZ = minZ;
            this.step = step;
            this.width = width;
            this.depth = depth;
            this.minChunkX = minChunkX;
            this.minChunkZ = minChunkZ;
            this.chunksX = chunksX;
            this.chunksZ = chunksZ;
        }

        int columns() {
            return width * depth;
        }

        int chunkCount() {
            return chunksX * chunksZ;
        }

        int chunkXAt(int index) {
            return minChunkX + index % chunksX;
        }

        int chunkZAt(int index) {
            return minChunkZ + index / chunksX;
        }

        int blockX(int column) {
            return minX + column * step;
        }

        int blockZ(int row) {
            return minZ + row * step;
        }

        int firstColumn(int chunkX) {
            return Math.max(0, Math.ceilDiv(chunkX * 16 - minX, step));
        }

        int lastColumn(int chunkX) {
            return Math.min(width - 1, Math.floorDiv(chunkX * 16 + 15 - minX, step));
        }

        int firstRow(int chunkZ) {
            return Math.max(0, Math.ceilDiv(chunkZ * 16 - minZ, step));
        }

        int lastRow(int chunkZ) {
            return Math.min(depth - 1, Math.floorDiv(chunkZ * 16 + 15 - minZ, step));
        }
    }

    static ColumnWindow columnWindow(int minX, int minZ, int maxX, int maxZ, int step, Border border) throws WorldException {
        if (step != 1 && step != 2 && step != 4 && step != 8) {
            throw new WorldException("LIMIT", "Step must be 1, 2, 4 or 8");
        }
        if (maxX < minX || maxZ < minZ
                || Math.abs((long) minX) > MAX_COORDINATE || Math.abs((long) maxX) > MAX_COORDINATE
                || Math.abs((long) minZ) > MAX_COORDINATE || Math.abs((long) maxZ) > MAX_COORDINATE) {
            throw new WorldException("BOUNDS", "Window is invalid");
        }
        if (maxX - minX > MAX_SPAN || maxZ - minZ > MAX_SPAN) {
            throw new WorldException("LIMIT", "Window is too large");
        }
        int width = (maxX - minX) / step + 1;
        int depth = (maxZ - minZ) / step + 1;
        if ((long) width * depth > MAX_COLUMNS) {
            throw new WorldException("LIMIT", "Window has too many columns");
        }
        if (!border.intersects(minX, minZ, maxX, maxZ)) {
            throw new WorldException("BOUNDS", "Window is outside the world border");
        }
        int lastX = minX + (width - 1) * step;
        int lastZ = minZ + (depth - 1) * step;
        int minChunkX = Math.floorDiv(minX, 16);
        int minChunkZ = Math.floorDiv(minZ, 16);
        int chunksX = Math.floorDiv(lastX, 16) - minChunkX + 1;
        int chunksZ = Math.floorDiv(lastZ, 16) - minChunkZ + 1;
        if ((long) chunksX * chunksZ > MAX_CHUNKS) {
            throw new WorldException("LIMIT", "Window needs too many chunks");
        }
        return new ColumnWindow(minX, minZ, step, width, depth, minChunkX, minChunkZ, chunksX, chunksZ);
    }

    /** Outstanding chunk loads per wave; step 1 reads 256 columns per chunk, so its waves stay smaller. */
    static int waveSize(int step) {
        int perAxis = 16 / step;
        return Math.max(1, Math.min(MAX_WAVE, 2048 / (perAxis * perAxis)));
    }

    // ---- block classification ----

    /** Kind in the low two bits plus FLAG_BUILT when the block is man-made; name is the Bukkit Material name. */
    static int classify(String materialName) {
        String name = materialName.toLowerCase(Locale.ROOT);
        if (name.equals("air") || name.equals("cave_air") || name.equals("void_air")) return KIND_AIR;
        if (WATERS.contains(name)) return KIND_WATER;
        int flag = isBuilt(name) ? FLAG_BUILT : 0;
        if (GROWTH.matcher(name).find() || EXTRA_GROWTH.matcher(name).find()) return KIND_GROWTH | flag;
        return KIND_GROUND | flag;
    }

    static boolean isBuilt(String name) {
        if (NATURAL.contains(name)) return false;
        if (BUILT_NAMES.contains(name)) return true;
        if (BUILT_PATTERN.matcher(name).find()) return true;
        return name.contains("copper") && !name.startsWith("raw_") && !name.endsWith("_ore");
    }

    // ---- column scan ----

    /** Read access to one loaded chunk: x and z are chunk-local, y is absolute. */
    interface ChunkView {
        /** Classification code (see classify) of the block. */
        int kindAt(int x, int y, int z);

        /** Highest block y of the heightmap; a value below the world minimum for an empty column. */
        int topY(int x, int z);

        /** Request-local biome id (see BiomeRegistry). */
        int biomeAt(int x, int y, int z);
    }

    static final class Scan {
        int ground;
        int water;
        int canopy;
        boolean built;
    }

    /**
     * Surface of one column (same semantics as scanColumn in packages/bot-client/src/giga/read.ts): the first block
     * that is neither air, water nor growth is the ground, the top water or ice block is the water surface and the
     * growth above the ground (without water) is the canopy. A column without ground reports the world minimum.
     */
    static void scan(ChunkView view, int x, int z, int minY, int maxY, Scan out) {
        int water = NO_WATER;
        boolean sawGrowth = false;
        boolean hasTop = false;
        int top = minY;
        boolean built = false;
        int ground = minY;
        int canopy = 0;
        for (int y = Math.min(view.topY(x, z), maxY); y >= minY; y--) {
            int code = view.kindAt(x, y, z);
            int kind = code & KIND_MASK;
            if (kind == KIND_AIR) continue;
            if (!hasTop) {
                hasTop = true;
                top = y;
                built = (code & FLAG_BUILT) != 0;
            }
            if (kind == KIND_WATER) {
                if (water == NO_WATER) water = y;
                continue;
            }
            if (kind == KIND_GROWTH) {
                sawGrowth = true;
                continue;
            }
            ground = y;
            if (sawGrowth && water == NO_WATER) canopy = Math.max(0, top - y);
            break;
        }
        out.ground = ground;
        out.water = water;
        out.canopy = Math.min(MAX_ARRAY_VALUE, canopy);
        out.built = built;
    }

    static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }

    static int percent(int count, int total) {
        if (total <= 0) return 0;
        return (int) ((100L * count + total / 2) / total);
    }

    // ---- aggregation ----

    /** Request-local biome ids; the reply carries its own palette. */
    static final class BiomeRegistry {
        private final Map<String, Integer> ids = new HashMap<String, Integer>();
        private final List<String> keys = new ArrayList<String>();

        int idOf(String key) {
            Integer known = ids.get(key);
            if (known != null) return known.intValue();
            int id = keys.size();
            keys.add(key);
            ids.put(key, Integer.valueOf(id));
            return id;
        }

        String keyOf(int id) {
            return keys.get(id);
        }

        int size() {
            return keys.size();
        }
    }

    /** The 16 samples of one macro cell. */
    static final class CellStats {
        static final int MAX_SAMPLES = 16;
        private final int[] biomeIds = new int[MAX_SAMPLES];
        private final int[] biomeCounts = new int[MAX_SAMPLES];
        private int distinct;
        private int count;
        private long groundSum;
        private int minGround;
        private int maxGround;
        private int wetCount;
        private int maxDepth;
        private int treeCount;
        private int builtCount;

        void reset() {
            distinct = 0;
            count = 0;
            groundSum = 0L;
            minGround = 0;
            maxGround = 0;
            wetCount = 0;
            maxDepth = 0;
            treeCount = 0;
            builtCount = 0;
        }

        void add(Scan scan, int biomeId) {
            if (count >= MAX_SAMPLES) throw new IllegalStateException("Too many samples");
            if (count == 0) {
                minGround = scan.ground;
                maxGround = scan.ground;
            } else {
                minGround = Math.min(minGround, scan.ground);
                maxGround = Math.max(maxGround, scan.ground);
            }
            count++;
            groundSum += scan.ground;
            if (scan.water != NO_WATER) {
                wetCount++;
                maxDepth = Math.max(maxDepth, scan.water - scan.ground + 1);
            }
            if (scan.canopy > 2) treeCount++;
            if (scan.built) builtCount++;
            for (int index = 0; index < distinct; index++) {
                if (biomeIds[index] == biomeId) {
                    biomeCounts[index]++;
                    return;
                }
            }
            biomeIds[distinct] = biomeId;
            biomeCounts[distinct] = 1;
            distinct++;
        }

        int count() {
            return count;
        }

        /** Rounded mean of the sampled ground heights. */
        int ground() {
            if (count == 0) return 0;
            return (int) Math.floorDiv(2L * groundSum + count, 2L * count);
        }

        int wet() {
            return percent(wetCount, count);
        }

        int depth() {
            return clamp(maxDepth, 0, MAX_ARRAY_VALUE);
        }

        int rough() {
            return clamp(maxGround - minGround, 0, MAX_ARRAY_VALUE);
        }

        int tree() {
            return percent(treeCount, count);
        }

        int built() {
            return percent(builtCount, count);
        }

        /** Most frequent biome id; the one seen first wins a tie. */
        int biome() {
            int best = 0;
            int bestCount = 0;
            for (int index = 0; index < distinct; index++) {
                if (biomeCounts[index] > bestCount) {
                    bestCount = biomeCounts[index];
                    best = biomeIds[index];
                }
            }
            return best;
        }
    }

    /** Samples the 4x4 grid of one macro cell from its chunk. */
    static void sampleMacroCell(ChunkView view, int minY, int maxY, Scan scan, CellStats stats) {
        stats.reset();
        for (int row = 0; row < 4; row++) {
            for (int column = 0; column < 4; column++) {
                int x = MACRO_OFFSETS[column];
                int z = MACRO_OFFSETS[row];
                scan(view, x, z, minY, maxY, scan);
                stats.add(scan, view.biomeAt(x, clamp(scan.ground, minY, maxY), z));
            }
        }
    }

    /** Fills the output columns of the window that lie inside one chunk. */
    static void sampleColumns(ChunkView view, ColumnWindow window, int chunkX, int chunkZ,
            int minY, int maxY, Scan scan, ColumnGrid grid) {
        int firstColumn = window.firstColumn(chunkX);
        int lastColumn = window.lastColumn(chunkX);
        for (int row = window.firstRow(chunkZ); row <= window.lastRow(chunkZ); row++) {
            int z = window.blockZ(row) - chunkZ * 16;
            for (int column = firstColumn; column <= lastColumn; column++) {
                int x = window.blockX(column) - chunkX * 16;
                scan(view, x, z, minY, maxY, scan);
                grid.set(row * window.width + column, scan.ground, scan.water,
                        view.biomeAt(x, clamp(scan.ground, minY, maxY), z), scan.canopy);
            }
        }
    }

    // ---- result grids ----

    /** The 16x16 cells of a world.macro reply; cells start as "not reached". */
    static final class MacroGrid {
        final BiomeRegistry biomes;
        final int[] gen = new int[MACRO_CELLS];
        final int[] ground = new int[MACRO_CELLS];
        final int[] wet = new int[MACRO_CELLS];
        final int[] depth = new int[MACRO_CELLS];
        final int[] rough = new int[MACRO_CELLS];
        final int[] tree = new int[MACRO_CELLS];
        final int[] built = new int[MACRO_CELLS];
        final int[] biome = new int[MACRO_CELLS];
        final int[] claim = new int[MACRO_CELLS];

        MacroGrid(BiomeRegistry biomes) {
            this.biomes = biomes;
            Arrays.fill(gen, GEN_PENDING);
        }

        void missing(int index) {
            gen[index] = GEN_MISSING;
            ground[index] = 0;
            wet[index] = 0;
            depth[index] = 0;
            rough[index] = 0;
            tree[index] = 0;
            built[index] = 0;
            biome[index] = 0;
            claim[index] = 0;
        }

        void sampled(int index, CellStats stats, int claimCode) {
            gen[index] = GEN_SAMPLED;
            ground[index] = stats.ground();
            wet[index] = stats.wet();
            depth[index] = stats.depth();
            rough[index] = stats.rough();
            tree[index] = stats.tree();
            built[index] = stats.built();
            biome[index] = stats.biome();
            claim[index] = claimCode;
        }
    }

    /** The output columns of a world.columns reply; columns start as unknown. */
    static final class ColumnGrid {
        final BiomeRegistry biomes;
        final int size;
        final int[] ground;
        final int[] water;
        final int[] biome;
        final int[] canopy;
        final boolean[] known;

        ColumnGrid(BiomeRegistry biomes, int size) {
            this.biomes = biomes;
            this.size = size;
            this.ground = new int[size];
            this.water = new int[size];
            this.biome = new int[size];
            this.canopy = new int[size];
            this.known = new boolean[size];
            Arrays.fill(water, NO_WATER);
        }

        void set(int index, int groundY, int waterY, int biomeId, int canopyHeight) {
            ground[index] = groundY;
            water[index] = waterY;
            biome[index] = biomeId;
            canopy[index] = clamp(canopyHeight, 0, MAX_ARRAY_VALUE);
            known[index] = true;
        }
    }

    // ---- JSON ----

    static void appendString(StringBuilder out, String value) {
        out.append('"');
        for (int index = 0; index < value.length(); index++) {
            char ch = value.charAt(index);
            if (ch == '"') {
                out.append("\\\"");
            } else if (ch == '\\') {
                out.append("\\\\");
            } else if (ch == '\n') {
                out.append("\\n");
            } else if (ch == '\r') {
                out.append("\\r");
            } else if (ch == '\t') {
                out.append("\\t");
            } else if (ch < 0x20) {
                String hex = Integer.toHexString(ch);
                out.append("\\u");
                for (int pad = hex.length(); pad < 4; pad++) out.append('0');
                out.append(hex);
            } else {
                out.append(ch);
            }
        }
        out.append('"');
    }

    private static StringBuilder okHeader(int capacity, String requestId, String operation, String world) {
        StringBuilder out = new StringBuilder(capacity);
        out.append("{\"schemaVersion\":1,\"requestId\":");
        appendString(out, requestId);
        out.append(",\"status\":\"ok\",\"operation\":");
        appendString(out, operation);
        out.append(",\"world\":");
        appendString(out, world);
        return out;
    }

    private static void appendInts(StringBuilder out, String name, int[] values) {
        out.append(",\"").append(name).append("\":[");
        for (int index = 0; index < values.length; index++) {
            if (index > 0) out.append(',');
            out.append(values[index]);
        }
        out.append(']');
    }

    private static void appendPalette(StringBuilder out, List<String> keys) {
        out.append(",\"palette\":[");
        for (int index = 0; index < keys.size(); index++) {
            if (index > 0) out.append(',');
            appendString(out, keys.get(index));
        }
        out.append(']');
    }

    /** Palette in order of first appearance among the sampled cells, so it only holds biomes the reply uses. */
    private static final class Palette {
        private final BiomeRegistry registry;
        private final Map<Integer, Integer> indexById = new HashMap<Integer, Integer>();
        private final List<String> keys = new ArrayList<String>();

        Palette(BiomeRegistry registry) {
            this.registry = registry;
        }

        int indexOf(int registryId) {
            Integer known = indexById.get(Integer.valueOf(registryId));
            if (known != null) return known.intValue();
            int index = keys.size();
            keys.add(registry.keyOf(registryId));
            indexById.put(Integer.valueOf(registryId), Integer.valueOf(index));
            return index;
        }
    }

    static String macroJson(String requestId, String world, MacroGrid grid) {
        Palette palette = new Palette(grid.biomes);
        int[] biome = new int[MACRO_CELLS];
        for (int index = 0; index < MACRO_CELLS; index++) {
            if (grid.gen[index] == GEN_SAMPLED) biome[index] = palette.indexOf(grid.biome[index]);
        }
        StringBuilder out = okHeader(16 * 1024, requestId, OP_MACRO, world);
        out.append(",\"cell\":").append(MACRO_CELL).append(",\"n\":").append(MACRO_N);
        appendPalette(out, palette.keys);
        appendInts(out, "gen", grid.gen);
        appendInts(out, "ground", grid.ground);
        appendInts(out, "wet", grid.wet);
        appendInts(out, "depth", grid.depth);
        appendInts(out, "rough", grid.rough);
        appendInts(out, "tree", grid.tree);
        appendInts(out, "built", grid.built);
        appendInts(out, "biome", biome);
        appendInts(out, "claim", grid.claim);
        out.append('}');
        return out.toString();
    }

    static String columnsJson(String requestId, String world, ColumnWindow window, ColumnGrid grid) {
        Palette palette = new Palette(grid.biomes);
        int[] biome = new int[grid.size];
        int[] known = new int[grid.size];
        for (int index = 0; index < grid.size; index++) {
            if (!grid.known[index]) continue;
            known[index] = 1;
            biome[index] = palette.indexOf(grid.biome[index]);
        }
        StringBuilder out = okHeader(grid.size * 26 + 1024, requestId, OP_COLUMNS, world);
        out.append(",\"minX\":").append(window.minX).append(",\"minZ\":").append(window.minZ);
        out.append(",\"width\":").append(window.width).append(",\"depth\":").append(window.depth);
        out.append(",\"step\":").append(window.step);
        appendPalette(out, palette.keys);
        appendInts(out, "ground", grid.ground);
        appendInts(out, "water", grid.water);
        appendInts(out, "biome", biome);
        appendInts(out, "canopy", grid.canopy);
        appendInts(out, "known", known);
        out.append('}');
        return out.toString();
    }

    static String indexJson(String requestId, String world, RegionIndex index, int spawnX, int spawnZ,
            int borderHalfSize, boolean chunky) {
        StringBuilder out = okHeader(index.regions.size() * 36 + 1024, requestId, OP_INDEX, world);
        out.append(",\"regions\":[");
        for (int position = 0; position < index.regions.size(); position++) {
            RegionEntry entry = index.regions.get(position);
            if (position > 0) out.append(',');
            out.append('[').append(entry.rx).append(',').append(entry.rz).append(',')
                    .append(entry.mtimeSeconds).append(',').append(entry.sizeKiB).append(']');
        }
        out.append("],\"source\":\"").append(index.files ? "files" : "probe").append('"');
        out.append(",\"spawn\":[").append(spawnX).append(',').append(spawnZ).append(']');
        out.append(",\"border\":").append(borderHalfSize);
        out.append(",\"chunky\":").append(chunky ? "true" : "false").append('}');
        return out.toString();
    }

    static String pregenJson(String requestId, String world, int x, int z, int radius) {
        StringBuilder out = okHeader(256, requestId, OP_PREGEN, world);
        out.append(",\"x\":").append(x).append(",\"z\":").append(z).append(",\"radius\":").append(radius);
        out.append(",\"started\":true}");
        return out.toString();
    }

    static String errorJson(String requestId, String operation, String code, String message) {
        String safeCode = ERROR_CODES.contains(code) ? code : "INTERNAL";
        String text = message == null ? "" : message;
        if (text.length() > MAX_MESSAGE_CHARS) text = text.substring(0, MAX_MESSAGE_CHARS);
        StringBuilder out = new StringBuilder(384);
        out.append("{\"schemaVersion\":1,\"requestId\":");
        appendString(out, requestId);
        out.append(",\"status\":\"error\",\"operation\":");
        appendString(out, operationOrUnknown(operation));
        out.append(",\"error\":{\"code\":\"").append(safeCode).append("\",\"message\":");
        appendString(out, text);
        out.append("}}");
        return out.toString();
    }

    // ---- region index ----

    static final class RegionEntry {
        final int rx;
        final int rz;
        final long mtimeSeconds;
        final int sizeKiB;

        RegionEntry(int rx, int rz, long mtimeSeconds, int sizeKiB) {
            this.rx = rx;
            this.rz = rz;
            this.mtimeSeconds = mtimeSeconds;
            this.sizeKiB = sizeKiB;
        }
    }

    /** files: the regions were listed from disk; otherwise they are a guess around the spawn. */
    static final class RegionIndex {
        final boolean files;
        final List<RegionEntry> regions;

        RegionIndex(boolean files, List<RegionEntry> regions) {
            this.files = files;
            this.regions = regions;
        }
    }

    /** Region coordinates of a canonical r.&lt;rx&gt;.&lt;rz&gt;.mca file name, or null. */
    static int[] parseRegionName(String fileName) {
        Matcher matcher = REGION_FILE.matcher(fileName);
        if (!matcher.matches()) return null;
        int rx = Integer.parseInt(matcher.group(1));
        int rz = Integer.parseInt(matcher.group(2));
        if (Math.abs(rx) > MAX_REGION_COORDINATE || Math.abs(rz) > MAX_REGION_COORDINATE) return null;
        return new int[] {rx, rz};
    }

    /** Regions with more than the 8 KiB header, i.e. at least one stored chunk. */
    static List<RegionEntry> listRegions(Path directory) throws IOException {
        List<RegionEntry> entries = new ArrayList<RegionEntry>();
        int visited = 0;
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(directory, "r.*.*.mca")) {
            for (Path path : stream) {
                if (++visited > MAX_LISTED_FILES) break;
                Path fileName = path.getFileName();
                if (fileName == null) continue;
                int[] coordinates = parseRegionName(fileName.toString());
                if (coordinates == null) continue;
                BasicFileAttributes attributes;
                try {
                    attributes = Files.readAttributes(path, BasicFileAttributes.class);
                } catch (IOException exception) {
                    continue;
                }
                if (!attributes.isRegularFile() || attributes.size() <= MIN_REGION_BYTES) continue;
                long sizeKiB = Math.min((long) Integer.MAX_VALUE, (attributes.size() + 1023L) / 1024L);
                entries.add(new RegionEntry(coordinates[0], coordinates[1],
                        Math.max(0L, attributes.lastModifiedTime().toMillis() / 1000L), (int) sizeKiB));
            }
        } catch (DirectoryIteratorException exception) {
            throw exception.getCause();
        }
        return entries;
    }

    /** Candidate region directories of the overworld that exist, older layout first. */
    static List<Path> regionDirectories(Path worldFolder) {
        List<Path> directories = new ArrayList<Path>(2);
        Path legacy = worldFolder.resolve("region");
        if (Files.isDirectory(legacy)) directories.add(legacy);
        Path dimension = worldFolder.resolve("dimensions").resolve("minecraft").resolve("overworld").resolve("region");
        if (Files.isDirectory(dimension)) directories.add(dimension);
        return directories;
    }

    static RegionIndex buildIndex(Path worldFolder, int spawnX, int spawnZ, Border border) {
        List<RegionEntry> listed = null;
        for (Path directory : regionDirectories(worldFolder)) {
            List<RegionEntry> entries;
            try {
                entries = listRegions(directory);
            } catch (IOException | RuntimeException exception) {
                continue;
            }
            if (listed == null) listed = entries;
            if (!entries.isEmpty()) {
                listed = entries;
                break;
            }
        }
        if (listed == null) return new RegionIndex(false, probe(spawnX, spawnZ, border));
        return new RegionIndex(true, nearest(listed, spawnX, spawnZ, MAX_REGIONS));
    }

    private static long distanceToSpawn(RegionEntry entry, int spawnX, int spawnZ) {
        long minX = entry.rx * 512L;
        long minZ = entry.rz * 512L;
        long dx = Math.max(Math.max(minX - spawnX, 0L), spawnX - (minX + 511L));
        long dz = Math.max(Math.max(minZ - spawnZ, 0L), spawnZ - (minZ + 511L));
        return dx * dx + dz * dz;
    }

    /** At most limit entries, the region closest to the spawn first (the spawn's own region has distance 0). */
    static List<RegionEntry> nearest(List<RegionEntry> entries, final int spawnX, final int spawnZ, int limit) {
        List<RegionEntry> sorted = new ArrayList<RegionEntry>(entries);
        Collections.sort(sorted, new Comparator<RegionEntry>() {
            @Override
            public int compare(RegionEntry left, RegionEntry right) {
                int byDistance = Long.compare(distanceToSpawn(left, spawnX, spawnZ), distanceToSpawn(right, spawnX, spawnZ));
                if (byDistance != 0) return byDistance;
                if (left.rx != right.rx) return Integer.compare(left.rx, right.rx);
                return Integer.compare(left.rz, right.rz);
            }
        });
        if (sorted.size() > limit) return new ArrayList<RegionEntry>(sorted.subList(0, limit));
        return sorted;
    }

    /** The 13x13 regions around the spawn region that touch the border, as "maybe generated" entries. */
    static List<RegionEntry> probe(int spawnX, int spawnZ, Border border) {
        int baseX = Math.floorDiv(spawnX, 512);
        int baseZ = Math.floorDiv(spawnZ, 512);
        List<RegionEntry> entries = new ArrayList<RegionEntry>();
        for (int dz = -PROBE_RADIUS; dz <= PROBE_RADIUS; dz++) {
            for (int dx = -PROBE_RADIUS; dx <= PROBE_RADIUS; dx++) {
                int rx = baseX + dx;
                int rz = baseZ + dz;
                if (Math.abs((long) rx) > MAX_REGION_COORDINATE || Math.abs((long) rz) > MAX_REGION_COORDINATE) continue;
                if (!border.intersects(rx * 512, rz * 512, rx * 512 + 511, rz * 512 + 511)) continue;
                entries.add(new RegionEntry(rx, rz, 0L, 0));
            }
        }
        return nearest(entries, spawnX, spawnZ, MAX_REGIONS);
    }

    // ---- pre-generation ----

    static boolean validWorldName(String name) {
        return name != null && WORLD_NAME.matcher(name).matches();
    }

    /** Console commands that configure and start one Chunky task, in dispatch order. */
    static List<String> pregenCommands(String world, int x, int z, int radius) throws WorldException {
        if (!validWorldName(world)) throw new WorldException("INTERNAL", "World name is not valid for Chunky");
        checkRadius(radius);
        List<String> commands = new ArrayList<String>(6);
        commands.add("chunky world " + world);
        commands.add("chunky center " + x + " " + z);
        commands.add("chunky radius " + radius);
        commands.add("chunky shape circle");
        commands.add("chunky pattern concentric");
        commands.add("chunky start");
        return commands;
    }

    static boolean cooldownActive(boolean everAccepted, long elapsedMillis) {
        return everAccepted && elapsedMillis < PREGEN_COOLDOWN_MS;
    }
}
