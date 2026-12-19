package com.festas.ai.bridge;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.stream.Stream;

/** Plain-main test (see build.gradle.kts worldMathTest) of the Bukkit-free logic behind the world.* requests. */
public final class WorldMathTest {
    private static final String REQUEST_ID = "6f1d3f0a-8b1e-4c52-9a41-3f6f5e2d7c10";
    private static final int MIN_Y = -64;
    private static final int MAX_Y = 319;

    private WorldMathTest() {}

    public static void main(String[] args) throws Exception {
        classifiesBlocksLikeTheBot();
        classifiesManMadeBlocks();
        scansColumnsLikeTheBot();
        aggregatesCellStatistics();
        samplesTheMacroGrid();
        packsMacroReplies();
        windowsFollowTheContract();
        windowsCoverEveryColumnOnce();
        fillsColumnsAcrossChunkBorders();
        packsColumnReplies();
        keepsRepliesUnderTheByteCap();
        parsesRegionFileNames();
        listsAndRanksRegions();
        probesAroundTheSpawn();
        preparesChunkyCommands();
        checksTheBorder();
        buildsEnvelopes();
        System.out.println("WorldMathTest passed");
    }

    private static void classifiesBlocksLikeTheBot() {
        for (String air : new String[] {"air", "cave_air", "void_air", "AIR"}) kind(air, WorldMath.KIND_AIR);
        for (String water : new String[] {"water", "bubble_column", "ice", "frosted_ice", "kelp", "kelp_plant", "seagrass",
                "tall_seagrass", "lava", "WATER"}) {
            kind(water, WorldMath.KIND_WATER);
        }
        for (String ground : new String[] {"stone", "dirt", "grass_block", "sand", "red_sand", "sandstone", "snow_block", "packed_ice",
                "blue_ice", "terracotta", "deepslate", "podzol", "mycelium", "gravel", "clay", "bedrock", "netherrack", "obsidian"}) {
            kind(ground, WorldMath.KIND_GROUND);
        }
        String[] growth = {"oak_log", "spruce_leaves", "mangrove_roots", "cherry_wood", "short_grass", "tall_grass", "fern", "large_fern",
                "sunflower", "rose_bush", "snow", "azalea", "sugar_cane", "cactus", "pumpkin", "melon", "red_mushroom_block",
                "brown_mushroom", "mushroom_stem", "vine", "dead_bush", "moss_carpet", "pink_petals", "leaf_litter", "short_dry_grass",
                "wildflowers", "glow_lichen", "sweet_berry_bush", "poppy", "dandelion", "blue_orchid", "oxeye_daisy", "bamboo", "cocoa",
                "hanging_roots", "lily_of_the_valley", "azure_bluet", "pink_tulip", "cornflower", "allium"};
        for (String name : growth) kind(name, WorldMath.KIND_GROWTH);
        // Growth the masterplan pattern does not name but that must never be mistaken for the ground.
        for (String name : new String[] {"lily_pad", "oak_sapling", "wheat", "carrots", "sea_pickle", "frogspawn", "pale_moss_carpet",
                "big_dripleaf", "torchflower", "pitcher_plant", "nether_wart"}) {
            kind(name, WorldMath.KIND_GROWTH);
        }
        check(WorldMath.classify("snow") != WorldMath.classify("snow_block"), "a snow layer is growth, a snow block is ground");
        check(WorldMath.classify("short_grass") == WorldMath.KIND_GROWTH, "grass is a plant");
        check(WorldMath.classify("grass_block") == WorldMath.KIND_GROUND, "a grass block is ground");
    }

    private static void classifiesManMadeBlocks() {
        String[] built = {"oak_planks", "oak_stairs", "stone_slab", "oak_fence", "oak_fence_gate", "cobblestone_wall", "iron_door",
                "oak_trapdoor", "bricks", "stone_bricks", "deepslate_tiles", "glass", "glass_pane", "white_stained_glass", "tinted_glass",
                "white_wool", "red_carpet", "blue_concrete", "blue_concrete_powder", "cyan_terracotta", "black_glazed_terracotta",
                "torch", "wall_torch", "soul_lantern", "lantern", "sea_lantern", "campfire", "crafting_table", "smithing_table", "furnace",
                "blast_furnace", "chest", "barrel", "red_bed", "white_banner", "bookshelf", "chiseled_bookshelf", "farmland", "dirt_path",
                "hay_block", "cobblestone", "ladder", "rail", "powered_rail", "scaffolding", "oak_sign", "oak_hanging_sign",
                "oak_pressure_plate", "oak_button", "flower_pot", "potted_oak_sapling", "polished_andesite", "chiseled_stone_bricks",
                "cut_sandstone", "smooth_stone", "smooth_sandstone", "quartz_block", "purpur_pillar", "prismarine_bricks",
                "iron_block", "gold_block", "copper_block", "waxed_cut_copper", "exposed_lightning_rod", "oak_shelf", "cauldron",
                "water_cauldron", "iron_bars", "iron_chain", "shulker_box", "white_candle", "stripped_oak_log", "bamboo_planks",
                "wheat", "tnt", "piston", "redstone_lamp", "stonecutter", "beehive", "bell", "lectern", "composter", "brewing_stand"};
        for (String name : built) {
            check((WorldMath.classify(name) & WorldMath.FLAG_BUILT) != 0, name + " is man-made");
        }
        String[] natural = {"grass_block", "dirt", "coarse_dirt", "sand", "sandstone", "red_sand", "red_sandstone", "terracotta",
                "white_terracotta", "orange_terracotta", "yellow_terracotta", "brown_terracotta", "red_terracotta", "light_gray_terracotta",
                "stone", "granite", "andesite", "diorite", "deepslate", "tuff", "calcite", "snow", "snow_block", "ice", "packed_ice",
                "blue_ice", "oak_leaves", "oak_log", "mangrove_roots", "red_mushroom_block", "brown_mushroom_block", "mushroom_stem",
                "water", "lava", "mossy_cobblestone", "moss_block", "moss_carpet", "pale_moss_carpet", "smooth_basalt", "raw_iron_block",
                "raw_copper_block", "copper_ore", "deepslate_copper_ore", "amethyst_block", "bee_nest", "netherrack", "obsidian", "gravel",
                "clay", "mud", "mycelium", "podzol", "short_grass", "poppy", "sugar_cane", "cactus", "pumpkin", "melon", "bamboo",
                "bone_block", "magma_block", "soul_sand", "end_stone", "sponge", "dripstone_block", "sculk"};
        for (String name : natural) {
            check((WorldMath.classify(name) & WorldMath.FLAG_BUILT) == 0, name + " is natural");
        }
        check(WorldMath.classify("OAK_PLANKS") == WorldMath.classify("oak_planks"), "material names are case-insensitive");
    }

    private static void scansColumnsLikeTheBot() {
        WorldMath.Scan scan = new WorldMath.Scan();

        scan(scan, 64, "grass_block", "dirt", "dirt", "stone");
        check(scan.ground == 64 && scan.water == WorldMath.NO_WATER && scan.canopy == 0 && !scan.built, "plain grass");

        scan(scan, 70, "oak_leaves", "oak_leaves", "oak_log", "oak_log", "oak_log", "grass_block", "dirt");
        check(scan.ground == 65 && scan.canopy == 5 && scan.water == WorldMath.NO_WATER && !scan.built, "a tree stands on its grass block");

        scan(scan, 62, "water", "water", "water", "water", "sand", "sand");
        check(scan.ground == 58 && scan.water == 62 && scan.canopy == 0, "lake bed below the water surface");

        scan(scan, 62, "kelp", "kelp_plant", "water", "seagrass", "gravel");
        check(scan.ground == 58 && scan.water == 62, "kelp and seagrass are skipped like water");

        scan(scan, 63, "ice", "water", "water", "gravel");
        check(scan.water == 63 && scan.ground == 60, "frozen lake: the ice is the surface");

        scan(scan, 63, "lily_pad", "water", "water", "clay");
        check(scan.water == 62 && scan.ground == 60 && scan.canopy == 0, "a lily pad is not ground and not canopy over water");

        scan(scan, 66, "snow", "grass_block", "dirt");
        check(scan.ground == 65 && scan.canopy == 1, "a snow layer is one block of growth");

        scan(scan, 40, "lava", "lava", "stone");
        check(scan.water == 40 && scan.ground == 38, "lava counts like the masterplan WATERY");

        scan(scan, 70, "air", "air", "stone", "stone");
        check(scan.ground == 68 && scan.canopy == 0, "a heightmap above the surface is walked down through air");

        scan(scan, 70, "oak_planks", "oak_planks", "air", "oak_planks", "dirt");
        check(scan.ground == 70 && scan.built, "the roof of a house is the ground and counts as built");

        scan(scan, 65, "moss_carpet", "grass_block");
        check(scan.ground == 64 && scan.canopy == 1 && !scan.built, "moss carpet is growth, not man-made");

        scan(scan, 64, "wheat", "farmland", "dirt");
        check(scan.ground == 63 && scan.built, "a crop field counts as built");

        scan(scan, 200, "oak_leaves", "oak_leaves", "air", "stone");
        check(scan.ground == 197 && scan.canopy == 3, "leaves floating above the ground");

        WorldMath.ChunkView empty = new WorldMath.ChunkView() {
            @Override public int kindAt(int x, int y, int z) { return WorldMath.KIND_AIR; }
            @Override public int topY(int x, int z) { return MIN_Y - 1; }
            @Override public int biomeAt(int x, int y, int z) { return 0; }
        };
        WorldMath.scan(empty, 3, 3, MIN_Y, MAX_Y, scan);
        check(scan.ground == MIN_Y && scan.water == WorldMath.NO_WATER && scan.canopy == 0 && !scan.built, "void column");

        WorldMath.ChunkView sky = new WorldMath.ChunkView() {
            @Override public int kindAt(int x, int y, int z) { return y < 100 ? WorldMath.KIND_GROUND : WorldMath.KIND_AIR; }
            @Override public int topY(int x, int z) { return 5000; }
            @Override public int biomeAt(int x, int y, int z) { return 0; }
        };
        WorldMath.scan(sky, 0, 0, MIN_Y, MAX_Y, scan);
        check(scan.ground == 99, "a heightmap beyond the build limit is clamped");

        WorldMath.ChunkView deep = new WorldMath.ChunkView() {
            @Override public int kindAt(int x, int y, int z) { return y > 0 ? WorldMath.KIND_WATER : WorldMath.KIND_AIR; }
            @Override public int topY(int x, int z) { return 200; }
            @Override public int biomeAt(int x, int y, int z) { return 0; }
        };
        WorldMath.scan(deep, 0, 0, MIN_Y, MAX_Y, scan);
        check(scan.ground == MIN_Y && scan.water == 200, "water over a void reports the world minimum as ground");
    }

    private static void aggregatesCellStatistics() {
        WorldMath.CellStats stats = new WorldMath.CellStats();
        WorldMath.Scan scan = new WorldMath.Scan();

        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, index < 8 ? 64 : 65, WorldMath.NO_WATER, 0, false, 0);
        check(stats.count() == 16 && stats.ground() == 65, "mean 64.5 rounds half up");
        check(stats.rough() == 1 && stats.wet() == 0 && stats.depth() == 0 && stats.tree() == 0 && stats.built() == 0, "dry cell");

        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, index < 8 ? -61 : -60, WorldMath.NO_WATER, 0, false, 0);
        check(stats.ground() == -60, "mean -60.5 rounds half up for negative heights");
        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, index == 0 ? 11 : 10, WorldMath.NO_WATER, 0, false, 0);
        check(stats.ground() == 10, "mean 10.06 rounds down");

        stats.reset();
        for (int index = 0; index < 16; index++) {
            boolean wet = index < 3;
            add(stats, scan, 50 - (wet ? 3 : 0), wet ? 61 + index : WorldMath.NO_WATER, index < 5 ? 3 : 2, index == 15, index % 4);
        }
        check(stats.wet() == 19, "3 of 16 samples are wet: 18.75 rounds to 19");
        check(stats.depth() == 61 + 2 - 47 + 1, "depth is the deepest water above the ground, inclusive");
        check(stats.tree() == 31, "5 of 16 samples carry canopy above 2: 31.25 rounds to 31");
        check(stats.built() == 6, "1 of 16 samples is built: 6.25 rounds to 6");
        check(stats.rough() == 3, "roughness is max minus min");

        stats.reset();
        add(stats, scan, 100, WorldMath.NO_WATER, 0, false, 7);
        add(stats, scan, 0, 400, 400, false, 8);
        check(stats.rough() == WorldMath.clamp(100, 0, 255) && stats.depth() == 255, "depth is capped at 255");
        stats.reset();
        add(stats, scan, 400, WorldMath.NO_WATER, 0, false, 7);
        add(stats, scan, 0, WorldMath.NO_WATER, 0, false, 7);
        check(stats.rough() == 255, "roughness is capped at 255");

        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, 10, WorldMath.NO_WATER, 0, false, index < 8 ? 4 : 5);
        check(stats.biome() == 4, "a biome tie goes to the one seen first");
        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, 10, WorldMath.NO_WATER, 0, false, index < 5 ? 4 : 5);
        check(stats.biome() == 5, "the most frequent biome wins");

        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, 10, WorldMath.NO_WATER, 0, false, 0);
        boolean rejected = false;
        try {
            add(stats, scan, 10, WorldMath.NO_WATER, 0, false, 0);
        } catch (IllegalStateException exception) {
            rejected = true;
        }
        check(rejected, "a cell takes at most 16 samples");

        check(WorldMath.percent(0, 16) == 0 && WorldMath.percent(16, 16) == 100 && WorldMath.percent(8, 16) == 50, "percent bounds");
        check(WorldMath.percent(1, 3) == 33 && WorldMath.percent(2, 3) == 67 && WorldMath.percent(1, 0) == 0, "percent rounding");
    }

    private static void samplesTheMacroGrid() {
        WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        final List<int[]> visited = new ArrayList<int[]>();
        Terrain flat = new Terrain() {
            @Override public String[] column(int x, int z) { return new String[] {"grass_block", "dirt"}; }
            @Override public int top(int x, int z) { return 64 + (x % 4 == 0 || z % 4 == 0 ? 20 : 0); }
            @Override public String biome(int x, int z) { return "minecraft:plains"; }
        };
        WorldMath.CellStats stats = new WorldMath.CellStats();
        WorldMath.Scan scan = new WorldMath.Scan();
        final WorldMath.ChunkView inner = new FakeChunk(flat, 5, -3, biomes);
        WorldMath.ChunkView recording = new WorldMath.ChunkView() {
            @Override public int kindAt(int x, int y, int z) { return inner.kindAt(x, y, z); }
            @Override public int topY(int x, int z) { visited.add(new int[] {x, z}); return inner.topY(x, z); }
            @Override public int biomeAt(int x, int y, int z) { return inner.biomeAt(x, y, z); }
        };
        WorldMath.sampleMacroCell(recording, MIN_Y, MAX_Y, scan, stats);
        check(visited.size() == 16, "a macro cell reads 16 columns");
        Set<String> seen = new java.util.TreeSet<String>();
        for (int[] column : visited) seen.add(column[0] + "," + column[1]);
        check(seen.size() == 16, "all 16 columns differ");
        for (int[] column : visited) {
            check(Arrays.binarySearch(WorldMath.MACRO_OFFSETS, column[0]) >= 0 && Arrays.binarySearch(WorldMath.MACRO_OFFSETS, column[1]) >= 0,
                    "columns sit at the offsets 2, 6, 10 and 14");
        }
        check(stats.ground() == 64 && stats.rough() == 0 && stats.count() == 16, "columns between the offsets are not sampled");
        check(biomes.keyOf(stats.biome()).equals("minecraft:plains"), "biome of the cell");

        check(WorldMath.macroChunkX(0, 0) == 1 && WorldMath.macroChunkX(0, 15) == 31 && WorldMath.macroChunkZ(0, 7) == 15, "sample chunk of region 0");
        check(WorldMath.macroChunkX(-1, 0) == -31 && WorldMath.macroChunkZ(-1, 15) == -1 && WorldMath.macroChunkX(3, 2) == 101,
                "sample chunk of other regions");
        for (int rx = -3; rx <= 3; rx++) {
            for (int cell = 0; cell < 16; cell++) {
                int chunk = WorldMath.macroChunkX(rx, cell);
                check(Math.floorDiv(chunk, 32) == rx && Math.floorDiv(chunk * 16 + 8, 32) == rx * 16 + cell,
                        "the sample chunk lies inside its 32x32 block cell");
            }
        }
    }

    private static void packsMacroReplies() {
        WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        int desert = biomes.idOf("minecraft:desert");
        int plains = biomes.idOf("minecraft:plains");
        int unused = biomes.idOf("minecraft:badlands");
        check(unused == 2 && biomes.size() == 3, "registry ids");
        WorldMath.MacroGrid grid = new WorldMath.MacroGrid(biomes);
        for (int index = 0; index < 256; index++) check(grid.gen[index] == 2, "cells start as not reached");

        WorldMath.CellStats stats = new WorldMath.CellStats();
        WorldMath.Scan scan = new WorldMath.Scan();
        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, 70, index < 4 ? 71 : WorldMath.NO_WATER, 0, index < 8, desert);
        grid.sampled(0, stats, 1);
        grid.missing(1);
        stats.reset();
        for (int index = 0; index < 16; index++) add(stats, scan, -5, WorldMath.NO_WATER, 3, false, plains);
        grid.sampled(17, stats, 2);
        grid.sampled(255, stats, 0);

        Map<String, Object> reply = obj(Json.parse(WorldMath.macroJson(REQUEST_ID, "world", grid)));
        check(reply.get("schemaVersion").equals(1L) && reply.get("status").equals("ok") && reply.get("operation").equals("world.macro"), "macro header");
        check(reply.get("requestId").equals(REQUEST_ID) && reply.get("world").equals("world"), "macro echoes id and world");
        check(reply.get("cell").equals(32L) && reply.get("n").equals(16L), "macro cell size");
        check(list(reply.get("palette")).equals(Arrays.<Object>asList("minecraft:desert", "minecraft:plains")), "palette keeps first appearance and drops unused biomes");
        for (String key : new String[] {"gen", "ground", "wet", "depth", "rough", "tree", "built", "biome", "claim"}) {
            check(list(reply.get(key)).size() == 256, key + " has 256 entries");
        }
        List<Object> gen = list(reply.get("gen"));
        check(gen.get(0).equals(1L) && gen.get(1).equals(0L) && gen.get(2).equals(2L) && gen.get(17).equals(1L) && gen.get(255).equals(1L), "gen states");
        check(list(reply.get("ground")).get(0).equals(70L) && list(reply.get("ground")).get(17).equals(-5L), "ground values");
        check(list(reply.get("wet")).get(0).equals(25L) && list(reply.get("depth")).get(0).equals(2L), "wet percent and depth");
        check(list(reply.get("built")).get(0).equals(50L) && list(reply.get("tree")).get(17).equals(100L), "built and tree percent");
        check(list(reply.get("claim")).get(0).equals(1L) && list(reply.get("claim")).get(17).equals(2L) && list(reply.get("claim")).get(255).equals(0L), "claim codes");
        List<Object> biome = list(reply.get("biome"));
        check(biome.get(0).equals(0L) && biome.get(17).equals(1L) && biome.get(255).equals(1L), "biome indexes point into the palette");
        for (int index = 0; index < 256; index++) {
            if (gen.get(index).equals(1L)) continue;
            for (String key : new String[] {"ground", "wet", "depth", "rough", "tree", "built", "biome", "claim"}) {
                check(list(reply.get(key)).get(index).equals(0L), key + " is 0 where nothing was sampled");
            }
        }

        WorldMath.MacroGrid untouched = new WorldMath.MacroGrid(new WorldMath.BiomeRegistry());
        Map<String, Object> empty = obj(Json.parse(WorldMath.macroJson(REQUEST_ID, "w\"x", untouched)));
        check(list(empty.get("palette")).isEmpty() && empty.get("world").equals("w\"x"), "nothing sampled: empty palette, escaped world");
        check(!list(empty.get("gen")).contains(0L) && !list(empty.get("gen")).contains(1L), "nothing sampled: every cell is not reached");
    }

    private static void windowsFollowTheContract() throws Exception {
        WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
        WorldMath.ColumnWindow full = WorldMath.columnWindow(0, 0, 127, 127, 1, border);
        check(full.width == 128 && full.depth == 128 && full.columns() == 16384 && full.chunkCount() == 64, "128x128 at step 1");
        WorldMath.ColumnWindow coarse = WorldMath.columnWindow(0, 0, 255, 255, 2, border);
        check(coarse.width == 128 && coarse.depth == 128 && coarse.chunkCount() == 256, "256x256 at step 2 needs exactly 256 chunks");
        WorldMath.ColumnWindow ragged = WorldMath.columnWindow(-33, -17, 30, 14, 4, border);
        check(ragged.width == 16 && ragged.depth == 8 && ragged.minChunkX == -3 && ragged.minChunkZ == -2
                && ragged.chunksX == 5 && ragged.chunksZ == 3, "negative window: " + ragged.width + "x" + ragged.depth);
        check(ragged.blockX(3) == -21 && ragged.blockZ(2) == -9 && ragged.chunkXAt(0) == -3 && ragged.chunkXAt(5) == -3
                && ragged.chunkZAt(5) == -1 && ragged.chunkZAt(14) == 0, "grid to block and chunk mapping");
        WorldMath.ColumnWindow single = WorldMath.columnWindow(15, 3, 16, 3, 8, border);
        check(single.width == 1 && single.depth == 1 && single.chunkCount() == 1, "a window never loads a chunk without a column");
        WorldMath.ColumnWindow floor = WorldMath.columnWindow(7, 7, 7 + 100, 7 + 9, 4, border);
        check(floor.width == 26 && floor.depth == 3, "width is floor(span / step) + 1");

        windowFails(0, 0, 255, 255, 3, border, "LIMIT");
        windowFails(0, 0, 255, 255, 0, border, "LIMIT");
        windowFails(0, 0, 255, 255, 16, border, "LIMIT");
        windowFails(0, 0, 1024, 0, 8, border, "LIMIT");
        windowFails(0, 0, 0, 1024, 8, border, "LIMIT");
        windowFails(0, 0, 1023, 1023, 1, border, "LIMIT");
        windowFails(0, 0, 1023, 1023, 8, border, "LIMIT");
        windowFails(8, 0, 262, 254, 2, border, "LIMIT");
        windowFails(5, 0, 4, 9, 1, border, "BOUNDS");
        windowFails(0, 5, 9, 4, 1, border, "BOUNDS");
        windowFails(-30_000_001, 0, -30_000_000, 5, 1, border, "BOUNDS");
        windowFails(0, 0, 30_000_001, 0, 1, border, "BOUNDS");
        windowFails(Integer.MIN_VALUE, 0, 0, 5, 1, border, "BOUNDS");
        check(WorldMath.columnWindow(0, 0, 1023, 1023 - 1008, 8, border).chunkCount() == 64 * 1, "1024x16 at step 8 is fine");

        WorldMath.Border small = new WorldMath.Border(100, -200, 1000);
        windowFails(600, -200, 700, -100, 1, small, "BOUNDS");
        windowFails(601, -200, 700, -100, 1, small, "BOUNDS");
        windowFails(-500, -200, -401, -100, 1, small, "BOUNDS");
        windowFails(0, -701, 10, -701, 1, small, "BOUNDS");
        check(WorldMath.columnWindow(599, -200, 700, -100, 1, small).width == 102, "the last block inside the border is accepted");
        check(WorldMath.columnWindow(-500, -200, -400, -100, 1, small).width == 101, "the first block inside the border is accepted");
        check(WorldMath.columnWindow(560, -200, 700, -100, 1, small).width == 141, "partly inside is accepted");

        check(WorldMath.waveSize(1) == 8 && WorldMath.waveSize(2) == 32 && WorldMath.waveSize(4) == 32 && WorldMath.waveSize(8) == 32,
                "wave sizes shrink for dense steps and never exceed 32");
    }

    private static void windowsCoverEveryColumnOnce() throws Exception {
        WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
        Random random = new Random(20250511L);
        int[] steps = {1, 2, 4, 8};
        int checkedWindows = 0;
        for (int attempt = 0; attempt < 3000 && checkedWindows < 400; attempt++) {
            int step = steps[random.nextInt(4)];
            int minX = random.nextInt(2001) - 1000;
            int minZ = random.nextInt(2001) - 1000;
            int maxX = minX + random.nextInt(260);
            int maxZ = minZ + random.nextInt(260);
            WorldMath.ColumnWindow window;
            try {
                window = WorldMath.columnWindow(minX, minZ, maxX, maxZ, step, border);
            } catch (WorldMath.WorldException exception) {
                continue;
            }
            checkedWindows++;
            int[] hits = new int[window.columns()];
            for (int chunk = 0; chunk < window.chunkCount(); chunk++) {
                int cx = window.chunkXAt(chunk);
                int cz = window.chunkZAt(chunk);
                check(window.firstColumn(cx) <= window.lastColumn(cx) && window.firstRow(cz) <= window.lastRow(cz),
                        "every chunk of the window holds a column");
                for (int row = window.firstRow(cz); row <= window.lastRow(cz); row++) {
                    for (int column = window.firstColumn(cx); column <= window.lastColumn(cx); column++) {
                        hits[row * window.width + column]++;
                        check(Math.floorDiv(window.blockX(column), 16) == cx && Math.floorDiv(window.blockZ(row), 16) == cz,
                                "a column is only read from the chunk it lies in");
                    }
                }
            }
            for (int index = 0; index < hits.length; index++) check(hits[index] == 1, "column " + index + " is covered exactly once");
        }
        check(checkedWindows == 400, "enough random windows were valid: " + checkedWindows);
    }

    private static void fillsColumnsAcrossChunkBorders() throws Exception {
        WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
        final WorldMath.ColumnWindow window = WorldMath.columnWindow(-20, -20, 45, 30, 2, border);
        final WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        Terrain terrain = new Terrain() {
            @Override public String[] column(int x, int z) {
                if ((x + z) % 7 == 0) return new String[] {"water", "water", "sand"};
                if (x % 5 == 0) return new String[] {"oak_leaves", "oak_log", "oak_log", "grass_block"};
                return new String[] {"stone"};
            }
            @Override public int top(int x, int z) { return 40 + Math.floorMod(x * 7 + z * 13, 16); }
            @Override public String biome(int x, int z) { return x < 0 ? "minecraft:plains" : "minecraft:desert"; }
        };
        WorldMath.ColumnGrid grid = new WorldMath.ColumnGrid(biomes, window.columns());
        for (int index = 0; index < window.columns(); index++) {
            check(!grid.known[index] && grid.ground[index] == 0 && grid.water[index] == WorldMath.NO_WATER && grid.canopy[index] == 0
                    && grid.biome[index] == 0, "columns start unknown");
        }
        WorldMath.Scan scan = new WorldMath.Scan();
        int skipped = 1;
        for (int chunk = 0; chunk < window.chunkCount(); chunk++) {
            if (chunk == skipped) continue;
            int cx = window.chunkXAt(chunk);
            int cz = window.chunkZAt(chunk);
            WorldMath.sampleColumns(new FakeChunk(terrain, cx, cz, biomes), window, cx, cz, MIN_Y, MAX_Y, scan, grid);
        }
        int unknown = 0;
        for (int row = 0; row < window.depth; row++) {
            for (int column = 0; column < window.width; column++) {
                int x = window.blockX(column);
                int z = window.blockZ(row);
                int index = row * window.width + column;
                if (!grid.known[index]) {
                    unknown++;
                    check(Math.floorDiv(x, 16) == window.chunkXAt(skipped) && Math.floorDiv(z, 16) == window.chunkZAt(skipped),
                            "only the skipped chunk stays unknown");
                    check(grid.ground[index] == 0 && grid.water[index] == WorldMath.NO_WATER && grid.biome[index] == 0 && grid.canopy[index] == 0,
                            "unknown columns keep their defaults");
                    continue;
                }
                WorldMath.scan(new FakeChunk(terrain, Math.floorDiv(x, 16), Math.floorDiv(z, 16), biomes),
                        Math.floorMod(x, 16), Math.floorMod(z, 16), MIN_Y, MAX_Y, scan);
                check(grid.ground[index] == scan.ground && grid.water[index] == scan.water && grid.canopy[index] == scan.canopy,
                        "column " + x + "," + z + " matches a direct scan");
                check(biomes.keyOf(grid.biome[index]).equals(x < 0 ? "minecraft:plains" : "minecraft:desert"), "biome of column " + x + "," + z);
            }
        }
        check(unknown > 0, "the skipped chunk left unknown columns");
    }

    private static void packsColumnReplies() throws Exception {
        WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
        WorldMath.ColumnWindow window = WorldMath.columnWindow(-5, 10, 2, 13, 1, border);
        check(window.width == 8 && window.depth == 4, "window of the reply test");
        WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        biomes.idOf("minecraft:never_used");
        WorldMath.ColumnGrid grid = new WorldMath.ColumnGrid(biomes, window.columns());
        grid.set(0, 64, WorldMath.NO_WATER, biomes.idOf("minecraft:plains"), 0);
        grid.set(1, 12, 62, biomes.idOf("minecraft:ocean"), 0);
        grid.set(9, -3, WorldMath.NO_WATER, biomes.idOf("minecraft:plains"), 999);
        grid.set(31, 80, WorldMath.NO_WATER, biomes.idOf("minecraft:ocean"), 7);

        Map<String, Object> reply = obj(Json.parse(WorldMath.columnsJson(REQUEST_ID, "world", window, grid)));
        check(reply.get("operation").equals("world.columns") && reply.get("status").equals("ok") && reply.get("schemaVersion").equals(1L), "columns header");
        check(reply.get("minX").equals(-5L) && reply.get("minZ").equals(10L) && reply.get("width").equals(8L)
                && reply.get("depth").equals(4L) && reply.get("step").equals(1L), "columns geometry");
        check(list(reply.get("palette")).equals(Arrays.<Object>asList("minecraft:plains", "minecraft:ocean")), "columns palette");
        for (String key : new String[] {"ground", "water", "biome", "canopy", "known"}) check(list(reply.get(key)).size() == 32, key + " has width * depth entries");
        List<Object> known = list(reply.get("known"));
        List<Object> water = list(reply.get("water"));
        List<Object> ground = list(reply.get("ground"));
        List<Object> biome = list(reply.get("biome"));
        List<Object> canopy = list(reply.get("canopy"));
        check(known.get(0).equals(1L) && known.get(1).equals(1L) && known.get(2).equals(0L) && known.get(9).equals(1L) && known.get(31).equals(1L), "known flags");
        check(water.get(0).equals(-32768L) && water.get(1).equals(62L) && water.get(2).equals(-32768L), "water sentinel");
        check(ground.get(1).equals(12L) && ground.get(9).equals(-3L) && ground.get(2).equals(0L), "ground values");
        check(biome.get(0).equals(0L) && biome.get(1).equals(1L) && biome.get(31).equals(1L) && biome.get(2).equals(0L), "biome indexes");
        check(canopy.get(9).equals(255L) && canopy.get(31).equals(7L) && canopy.get(2).equals(0L), "canopy is capped at 255");
    }

    private static void keepsRepliesUnderTheByteCap() throws Exception {
        WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
        WorldMath.ColumnWindow window = WorldMath.columnWindow(-64, -64, 63, 63, 1, border);
        WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        for (int index = 0; index < 300; index++) biomes.idOf("minecraft:a_rather_long_custom_biome_name_" + index);
        WorldMath.ColumnGrid grid = new WorldMath.ColumnGrid(biomes, window.columns());
        for (int index = 0; index < window.columns(); index++) {
            grid.set(index, index % 2 == 0 ? -2032 : 2031, index % 3 == 0 ? WorldMath.NO_WATER : -2032, 299 - index % 300, 255);
        }
        String columns = WorldMath.columnsJson(REQUEST_ID, "a".repeat(128), window, grid);
        check(columns.length() < WorldMath.MAX_REPLY_BYTES / 2, "a full columns reply stays far below the cap: " + columns.length());

        List<WorldMath.RegionEntry> entries = new ArrayList<WorldMath.RegionEntry>();
        for (int index = 0; index < WorldMath.MAX_REGIONS; index++) entries.add(new WorldMath.RegionEntry(-58594, -58594, 4_000_000_000L, 99_999_999));
        String index = WorldMath.indexJson(REQUEST_ID, "a".repeat(128), new WorldMath.RegionIndex(true, entries), -30_000_000, -30_000_000, 29_999_984, true);
        check(index.length() < WorldMath.MAX_REPLY_BYTES / 2, "a full index reply stays far below the cap: " + index.length());
        check(list(obj(Json.parse(index)).get("regions")).size() == WorldMath.MAX_REGIONS, "index entries survive the round trip");
    }

    private static void parsesRegionFileNames() {
        check(Arrays.equals(WorldMath.parseRegionName("r.0.0.mca"), new int[] {0, 0}), "origin region");
        check(Arrays.equals(WorldMath.parseRegionName("r.-1.25.mca"), new int[] {-1, 25}), "negative region");
        check(Arrays.equals(WorldMath.parseRegionName("r.58594.-58594.mca"), new int[] {58594, -58594}), "world edge region");
        for (String bad : new String[] {"r.0.0.mcc", "r.0.0.mca.tmp", "r.0.mca", "r.00.0.mca", "r.-0.0.mca", "r.+1.0.mca", "r.1.2.3.mca", "r..1.mca",
                "r.58595.0.mca", "r.0.-58595.mca", "r.1234567.0.mca", "r.a.b.mca", "R.0.0.mca", "x/r.0.0.mca", "r.0.0.mca\n", "", "r.0.0.MCA", "r.1 .0.mca"}) {
            check(WorldMath.parseRegionName(bad) == null, "not a region file name: " + bad);
        }
    }

    private static void listsAndRanksRegions() throws Exception {
        Path root = Files.createTempDirectory("worldmath");
        try {
            Path legacy = Files.createDirectories(root.resolve("legacy").resolve("region"));
            sparse(legacy.resolve("r.0.0.mca"), 12_288, 1_700_000_001_500L);
            sparse(legacy.resolve("r.-1.0.mca"), 8_193, 1_700_000_002_000L);
            sparse(legacy.resolve("r.5.5.mca"), 8_192, 1_700_000_000_000L);
            sparse(legacy.resolve("r.6.6.mca"), 0, 1_700_000_000_000L);
            sparse(legacy.resolve("r.1.-2.mca"), 1_048_577, 1_700_000_003_000L);
            sparse(legacy.resolve("r.0.0.mca.bak"), 20_000, 0L);
            sparse(legacy.resolve("level.dat"), 20_000, 0L);
            sparse(legacy.resolve("r.007.0.mca"), 20_000, 0L);
            sparse(legacy.resolve("r.99999999999.0.mca"), 20_000, 0L);
            Files.createDirectories(legacy.resolve("r.9.9.mca"));

            List<WorldMath.RegionEntry> listed = WorldMath.listRegions(legacy);
            check(listed.size() == 3, "only region files above the 8 KiB header count: " + listed.size());
            WorldMath.RegionEntry origin = find(listed, 0, 0);
            check(origin.sizeKiB == 12 && origin.mtimeSeconds == 1_700_000_001L, "size in KiB and mtime in seconds");
            check(find(listed, -1, 0).sizeKiB == 9, "8193 bytes round up to 9 KiB");
            check(find(listed, 1, -2).sizeKiB == 1025, "1 MiB plus one byte rounds up");

            WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
            WorldMath.RegionIndex index = WorldMath.buildIndex(root.resolve("legacy"), 700, -900, border);
            check(index.files && index.regions.size() == 3, "listed index");
            check(index.regions.get(0).rx == 1 && index.regions.get(0).rz == -2, "the region nearest the spawn comes first");
            check(index.regions.get(1).rx == 0 && index.regions.get(1).rz == 0 && index.regions.get(2).rx == -1, "regions follow by distance");

            Path dimension = Files.createDirectories(root.resolve("new").resolve("dimensions").resolve("minecraft").resolve("overworld").resolve("region"));
            sparse(dimension.resolve("r.2.3.mca"), 30_000, 1_700_000_005_000L);
            WorldMath.RegionIndex fromDimension = WorldMath.buildIndex(root.resolve("new"), 0, 0, border);
            check(fromDimension.files && fromDimension.regions.size() == 1 && fromDimension.regions.get(0).rx == 2, "newer region layout");

            Files.createDirectories(root.resolve("both").resolve("region"));
            Path both = Files.createDirectories(root.resolve("both").resolve("dimensions").resolve("minecraft").resolve("overworld").resolve("region"));
            sparse(both.resolve("r.4.4.mca"), 30_000, 1_700_000_005_000L);
            WorldMath.RegionIndex migrated = WorldMath.buildIndex(root.resolve("both"), 0, 0, border);
            check(migrated.files && migrated.regions.size() == 1 && migrated.regions.get(0).rx == 4, "an empty legacy directory does not hide the newer one");

            Files.createDirectories(root.resolve("empty").resolve("region"));
            WorldMath.RegionIndex nothing = WorldMath.buildIndex(root.resolve("empty"), 0, 0, border);
            check(nothing.files && nothing.regions.isEmpty(), "an existing but empty region directory is an empty file listing");

            Files.createDirectories(root.resolve("fresh"));
            WorldMath.RegionIndex probe = WorldMath.buildIndex(root.resolve("fresh"), 0, 0, border);
            check(!probe.files && probe.regions.size() == 169, "no region directory: probe");
            check(WorldMath.buildIndex(root.resolve("does-not-exist"), 0, 0, border).files == false, "a missing world folder probes");
        } finally {
            deleteTree(root);
        }

        List<WorldMath.RegionEntry> many = new ArrayList<WorldMath.RegionEntry>();
        for (int index = 0; index < 5000; index++) many.add(new WorldMath.RegionEntry(index % 100 - 50, index / 100 - 25, 1L, 10));
        List<WorldMath.RegionEntry> nearest = WorldMath.nearest(many, 0, 0, WorldMath.MAX_REGIONS);
        check(nearest.size() == 4096, "index is capped at 4096 entries");
        check(nearest.get(0).rx == 0 && nearest.get(0).rz == 0, "the spawn region comes first");
        for (int index = 1; index < nearest.size(); index++) {
            check(distance(nearest.get(index - 1)) <= distance(nearest.get(index)), "sorted by distance at " + index);
        }
        List<WorldMath.RegionEntry> ties = new ArrayList<WorldMath.RegionEntry>();
        ties.add(new WorldMath.RegionEntry(1, 0, 1L, 10));
        ties.add(new WorldMath.RegionEntry(-1, -1, 1L, 10));
        ties.add(new WorldMath.RegionEntry(0, 1, 1L, 10));
        ties.add(new WorldMath.RegionEntry(-1, 0, 1L, 10));
        ties.add(new WorldMath.RegionEntry(0, -1, 1L, 10));
        ties.add(new WorldMath.RegionEntry(0, 0, 1L, 10));
        List<WorldMath.RegionEntry> ordered = WorldMath.nearest(ties, 0, 0, 10);
        int[][] expected = {{0, 0}, {-1, 0}, {0, -1}, {-1, -1}, {0, 1}, {1, 0}};
        for (int index = 0; index < expected.length; index++) {
            check(ordered.get(index).rx == expected[index][0] && ordered.get(index).rz == expected[index][1],
                    "equal distances are ordered by rx and then rz at " + index);
        }
        check(WorldMath.nearest(ties, 0, 0, 2).size() == 2, "limit applies after sorting");
        WorldMath.RegionEntry farSpawn = WorldMath.nearest(ties, 1200, -700, 1).get(0);
        check(farSpawn.rx == 0 && farSpawn.rz == -1, "distance is measured from the spawn, wherever it is");
    }

    private static void probesAroundTheSpawn() {
        WorldMath.Border border = new WorldMath.Border(0, 0, 60_000_000);
        List<WorldMath.RegionEntry> probe = WorldMath.probe(0, 0, border);
        check(probe.size() == 169, "13x13 probe regions");
        check(probe.get(0).rx == 0 && probe.get(0).rz == 0 && probe.get(0).mtimeSeconds == 0L && probe.get(0).sizeKiB == 0, "spawn region first, mtime and size 0");
        boolean[] seen = new boolean[169];
        for (WorldMath.RegionEntry entry : probe) {
            check(entry.rx >= -6 && entry.rx <= 6 && entry.rz >= -6 && entry.rz <= 6, "inside the square");
            seen[(entry.rz + 6) * 13 + entry.rx + 6] = true;
        }
        for (boolean value : seen) check(value, "every region of the square is listed");

        List<WorldMath.RegionEntry> shifted = WorldMath.probe(-1, 513, border);
        check(shifted.get(0).rx == -1 && shifted.get(0).rz == 1, "negative spawn uses floorDiv");
        check(shifted.size() == 169 && find(shifted, -7, -5) != null && find(shifted, 5, 7) != null, "square around the spawn region");

        WorldMath.Border small = new WorldMath.Border(0, 0, 1024);
        List<WorldMath.RegionEntry> near = WorldMath.probe(0, 0, small);
        check(near.size() == 4 && find(near, -1, -1) != null && find(near, 0, 0) != null, "regions beyond the border are not probed: " + near.size());
        List<WorldMath.RegionEntry> edge = WorldMath.probe(29_999_000, 0, border);
        check(edge.size() == 9 * 13, "regions beyond the world edge are not probed: " + edge.size());
        for (WorldMath.RegionEntry entry : edge) check(Math.abs(entry.rx) <= 58_594, "region coordinates stay inside the world");
    }

    private static void preparesChunkyCommands() throws Exception {
        List<String> commands = WorldMath.pregenCommands("world", -128, 4096, 512);
        check(commands.equals(Arrays.asList("chunky world world", "chunky center -128 4096", "chunky radius 512", "chunky shape circle",
                "chunky pattern concentric", "chunky start")), "commands in dispatch order: " + commands);
        check(WorldMath.pregenCommands("My_World-1.2", 0, 0, 64).get(0).equals("chunky world My_World-1.2"), "world name with allowed punctuation");
        check(WorldMath.pregenCommands("world", 0, 0, 2048).get(2).equals("chunky radius 2048"), "largest radius");
        for (String bad : new String[] {"", "my world", "world; stop", "world\nstart", "wörld", "a".repeat(65), "w/../x", "world$"}) {
            check(!WorldMath.validWorldName(bad), "invalid world name: " + bad);
            pregenFails(bad, 0, 0, 100, "INTERNAL");
        }
        check(WorldMath.validWorldName("a".repeat(64)) && !WorldMath.validWorldName(null), "world name bounds");
        pregenFails("world", 0, 0, 63, "LIMIT");
        pregenFails("world", 0, 0, 2049, "LIMIT");
        pregenFails("world", 0, 0, -512, "LIMIT");
        pregenFails("world", 0, 0, Integer.MAX_VALUE, "LIMIT");

        check(!WorldMath.cooldownActive(false, 0L), "no pregen accepted yet");
        check(WorldMath.cooldownActive(true, 0L) && WorldMath.cooldownActive(true, 119_999L), "cooling down within 120 s");
        check(!WorldMath.cooldownActive(true, 120_000L) && !WorldMath.cooldownActive(true, 500_000L), "cooldown is over after 120 s");
    }

    private static void checksTheBorder() throws Exception {
        WorldMath.Border border = new WorldMath.Border(100.0, -200.0, 1000.0);
        check(border.contains(-400, -700) && border.contains(599, 299) && !border.contains(600, 0) && !border.contains(-401, 0)
                && !border.contains(0, 300) && !border.contains(0, -701), "contains uses the half-open rectangle of whole blocks");
        check(border.intersects(599, 299, 700, 400) && !border.intersects(600, 300, 700, 400), "rectangle intersection");
        check(border.halfSize() == 500, "half size of the border");
        check(new WorldMath.Border(0, 0, 59_999_968).halfSize() == 29_999_984, "default border half size");
        check(new WorldMath.Border(0, 0, 6.0E7).halfSize() == 29_999_984 && new WorldMath.Border(0, 0, 1).halfSize() == 1 && new WorldMath.Border(0, 0, 0.2).halfSize() == 0,
                "half size is clamped and rounded");
        check(new WorldMath.Border(0.5, 0.5, 999).contains(-499, -499) && !new WorldMath.Border(0.5, 0.5, 999).contains(500, 0), "fractional centres");

        WorldMath.Border small = new WorldMath.Border(0, 0, 1000);
        WorldMath.checkRegion(0, 0, small);
        WorldMath.checkRegion(-1, -1, small);
        regionFails(1, 0, small);
        regionFails(0, 1, small);
        regionFails(-2, 0, small);
        regionFails(58_595, 0, new WorldMath.Border(0, 0, 60_000_000));
        regionFails(0, -58_595, new WorldMath.Border(0, 0, 60_000_000));
        WorldMath.Border world = new WorldMath.Border(0, 0, 59_999_968);
        WorldMath.checkRegion(58_593, -58_594, world);
        regionFails(58_594, 0, world);
        regionFails(0, 58_594, world);
        regionFails(Integer.MIN_VALUE, 0, small);
        WorldMath.checkRegion(1, 0, new WorldMath.Border(512.5, 0, 1000));
    }

    private static void buildsEnvelopes() throws Exception {
        check(WorldMath.operationOrUnknown("world.index").equals("world.index") && WorldMath.operationOrUnknown("world.macro").equals("world.macro")
                && WorldMath.operationOrUnknown("world.columns").equals("world.columns") && WorldMath.operationOrUnknown("world.pregen").equals("world.pregen"),
                "known operations");
        for (String other : new String[] {"world.nope", "world.", "atlas.get", "", null, "world.index\"}"}) {
            check(WorldMath.operationOrUnknown(other).equals("world.unknown"), "unknown operation: " + other);
        }

        Set<String> base = WorldMath.requestKeys("world.index");
        check(base.equals(new java.util.HashSet<String>(Arrays.asList("schemaVersion", "requestId", "deadline", "operation", "world"))), "index has no extras");
        check(WorldMath.requestKeys("world.macro").containsAll(Arrays.asList("rx", "rz")) && WorldMath.requestKeys("world.macro").size() == 7, "macro keys");
        check(WorldMath.requestKeys("world.columns").containsAll(Arrays.asList("minX", "minZ", "maxX", "maxZ", "step"))
                && WorldMath.requestKeys("world.columns").size() == 10, "columns keys");
        check(WorldMath.requestKeys("world.pregen").containsAll(Arrays.asList("x", "z", "radius")) && WorldMath.requestKeys("world.pregen").size() == 8, "pregen keys");

        check(WorldMath.exactInt(5.0) == 5 && WorldMath.exactInt(-1.0) == -1 && WorldMath.exactInt(Integer.MAX_VALUE) == Integer.MAX_VALUE
                && WorldMath.exactInt(Integer.MIN_VALUE) == Integer.MIN_VALUE, "exact integers");
        for (double bad : new double[] {0.5, -0.1, 2147483648.0, -2147483649.0, Double.NaN, Double.POSITIVE_INFINITY, 1e300}) {
            try {
                WorldMath.exactInt(bad);
                throw new AssertionError("must reject " + bad);
            } catch (WorldMath.WorldException exception) {
                check(exception.code().equals("INTERNAL"), "malformed numbers are INTERNAL");
            }
        }

        Map<String, Object> ok = obj(Json.parse(WorldMath.pregenJson(REQUEST_ID, "world", -5, 7, 256)));
        check(ok.get("status").equals("ok") && ok.get("operation").equals("world.pregen") && ok.get("x").equals(-5L) && ok.get("z").equals(7L)
                && ok.get("radius").equals(256L) && ok.get("started").equals(Boolean.TRUE) && ok.size() == 9, "pregen reply");

        WorldMath.RegionIndex index = new WorldMath.RegionIndex(false, Arrays.asList(new WorldMath.RegionEntry(-1, 2, 0L, 0)));
        Map<String, Object> reply = obj(Json.parse(WorldMath.indexJson(REQUEST_ID, "world", index, -33, 5, 500, false)));
        check(reply.get("source").equals("probe") && reply.get("chunky").equals(Boolean.FALSE) && reply.get("border").equals(500L)
                && list(reply.get("spawn")).equals(Arrays.<Object>asList(-33L, 5L)), "index reply");
        check(list(list(reply.get("regions")).get(0)).equals(Arrays.<Object>asList(-1L, 2L, 0L, 0L)), "region tuple");
        Map<String, Object> files = obj(Json.parse(WorldMath.indexJson(REQUEST_ID, "world", new WorldMath.RegionIndex(true, new ArrayList<WorldMath.RegionEntry>()), 0, 0, 0, true)));
        check(files.get("source").equals("files") && files.get("chunky").equals(Boolean.TRUE) && list(files.get("regions")).isEmpty(), "empty file index");

        Map<String, Object> error = obj(Json.parse(WorldMath.errorJson(REQUEST_ID, "world.columns", "LIMIT", "Window is too large")));
        check(error.get("status").equals("error") && error.get("operation").equals("world.columns") && error.get("schemaVersion").equals(1L)
                && error.get("requestId").equals(REQUEST_ID) && error.size() == 5, "error envelope");
        Map<String, Object> detail = obj(error.get("error"));
        check(detail.get("code").equals("LIMIT") && detail.get("message").equals("Window is too large") && detail.size() == 2, "error detail");
        for (String code : new String[] {"BOUNDS", "LIMIT", "TIMEOUT", "UNLOADED", "PAUSED", "INTERNAL"}) {
            check(obj(obj(Json.parse(WorldMath.errorJson(REQUEST_ID, "world.index", code, "m"))).get("error")).get("code").equals(code), "code " + code);
        }
        check(obj(obj(Json.parse(WorldMath.errorJson(REQUEST_ID, "world.index", "SNAPSHOT", "m"))).get("error")).get("code").equals("INTERNAL"), "unknown codes become INTERNAL");
        check(obj(Json.parse(WorldMath.errorJson(REQUEST_ID, "nonsense", "LIMIT", "m"))).get("operation").equals("world.unknown"), "unknown operation in errors");
        String longMessage = "x".repeat(500);
        check(((String) obj(obj(Json.parse(WorldMath.errorJson(REQUEST_ID, "world.index", "LIMIT", longMessage))).get("error")).get("message")).length() == 200,
                "messages are cut to 200 characters");
        check(obj(obj(Json.parse(WorldMath.errorJson(REQUEST_ID, "world.index", "LIMIT", null))).get("error")).get("message").equals(""), "null message");

        StringBuilder text = new StringBuilder();
        WorldMath.appendString(text, "a\"b\\c\n\r\t\u0001\u001f/é");
        check(text.toString().equals("\"a\\\"b\\\\c\\n\\r\\t\\u0001\\u001f/é\""), "string escaping: " + text);
        check(Json.parse(text.toString()).equals("a\"b\\c\n\r\t\u0001\u001f/é"), "escaped string parses back");
    }

    // ---- helpers ----

    private static void kind(String name, int expected) {
        int code = WorldMath.classify(name);
        check((code & WorldMath.KIND_MASK) == expected, name + " has kind " + (code & WorldMath.KIND_MASK) + " instead of " + expected);
    }

    private static void scan(WorldMath.Scan scan, int top, String... names) {
        final WorldMath.ChunkView view = new FakeChunk(columnTerrain(top, names), 0, 0, new WorldMath.BiomeRegistry());
        WorldMath.scan(view, 4, 9, MIN_Y, MAX_Y, scan);
    }

    private static Terrain columnTerrain(final int top, final String[] names) {
        return new Terrain() {
            @Override public String[] column(int x, int z) { return names; }
            @Override public int top(int x, int z) { return top; }
            @Override public String biome(int x, int z) { return "minecraft:plains"; }
        };
    }

    private static void add(WorldMath.CellStats stats, WorldMath.Scan scan, int ground, int water, int canopy, boolean built, int biome) {
        scan.ground = ground;
        scan.water = water;
        scan.canopy = canopy;
        scan.built = built;
        stats.add(scan, biome);
    }

    private static void windowFails(int minX, int minZ, int maxX, int maxZ, int step, WorldMath.Border border, String code) {
        try {
            WorldMath.columnWindow(minX, minZ, maxX, maxZ, step, border);
        } catch (WorldMath.WorldException exception) {
            check(exception.code().equals(code), "window " + minX + "," + minZ + " to " + maxX + "," + maxZ + " step " + step + " must fail with "
                    + code + " but failed with " + exception.code());
            check(exception.getMessage() != null && exception.getMessage().length() <= WorldMath.MAX_MESSAGE_CHARS, "short message");
            return;
        }
        throw new AssertionError("window " + minX + "," + minZ + " to " + maxX + "," + maxZ + " step " + step + " must be rejected");
    }

    private static void regionFails(int rx, int rz, WorldMath.Border border) {
        try {
            WorldMath.checkRegion(rx, rz, border);
        } catch (WorldMath.WorldException exception) {
            check(exception.code().equals("BOUNDS"), "region outside the border is BOUNDS");
            return;
        }
        throw new AssertionError("region " + rx + "," + rz + " must be rejected");
    }

    private static void pregenFails(String world, int x, int z, int radius, String code) {
        try {
            WorldMath.pregenCommands(world, x, z, radius);
        } catch (WorldMath.WorldException exception) {
            check(exception.code().equals(code), "pregen " + world + " radius " + radius + " must fail with " + code + " but failed with " + exception.code());
            return;
        }
        throw new AssertionError("pregen " + world + " radius " + radius + " must be rejected");
    }

    private static WorldMath.RegionEntry find(List<WorldMath.RegionEntry> entries, int rx, int rz) {
        for (WorldMath.RegionEntry entry : entries) {
            if (entry.rx == rx && entry.rz == rz) return entry;
        }
        return null;
    }

    private static long distance(WorldMath.RegionEntry entry) {
        long dx = Math.max(Math.max(entry.rx * 512L, 0L), -(entry.rx * 512L + 511L));
        long dz = Math.max(Math.max(entry.rz * 512L, 0L), -(entry.rz * 512L + 511L));
        return dx * dx + dz * dz;
    }

    private static void sparse(Path path, long size, long modifiedMillis) throws IOException {
        try (RandomAccessFile file = new RandomAccessFile(path.toFile(), "rw")) {
            file.setLength(size);
        }
        Files.setLastModifiedTime(path, FileTime.fromMillis(modifiedMillis));
    }

    private static void deleteTree(Path root) throws IOException {
        try (Stream<Path> paths = Files.walk(root)) {
            List<Path> all = new ArrayList<Path>();
            paths.forEach(all::add);
            for (int index = all.size() - 1; index >= 0; index--) Files.deleteIfExists(all.get(index));
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> obj(Object value) {
        check(value instanceof Map, "expected a JSON object");
        return (Map<String, Object>) value;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> list(Object value) {
        check(value instanceof List, "expected a JSON array");
        return (List<Object>) value;
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    /** Synthetic terrain: per absolute column the block names from the heightmap top downwards (stone below the list). */
    private interface Terrain {
        String[] column(int x, int z);

        int top(int x, int z);

        String biome(int x, int z);
    }

    private static final class FakeChunk implements WorldMath.ChunkView {
        private final Terrain terrain;
        private final int chunkX;
        private final int chunkZ;
        private final WorldMath.BiomeRegistry biomes;

        FakeChunk(Terrain terrain, int chunkX, int chunkZ, WorldMath.BiomeRegistry biomes) {
            this.terrain = terrain;
            this.chunkX = chunkX;
            this.chunkZ = chunkZ;
            this.biomes = biomes;
        }

        @Override
        public int kindAt(int x, int y, int z) {
            check(x >= 0 && x < 16 && z >= 0 && z < 16, "chunk-local coordinates");
            check(y >= MIN_Y && y <= MAX_Y, "y inside the world: " + y);
            int ax = chunkX * 16 + x;
            int az = chunkZ * 16 + z;
            int depth = terrain.top(ax, az) - y;
            if (depth < 0) return WorldMath.KIND_AIR;
            String[] names = terrain.column(ax, az);
            return WorldMath.classify(depth < names.length ? names[depth] : "stone");
        }

        @Override
        public int topY(int x, int z) {
            check(x >= 0 && x < 16 && z >= 0 && z < 16, "chunk-local coordinates");
            return terrain.top(chunkX * 16 + x, chunkZ * 16 + z);
        }

        @Override
        public int biomeAt(int x, int y, int z) {
            check(y >= MIN_Y && y <= MAX_Y, "biome y inside the world: " + y);
            return biomes.idOf(terrain.biome(chunkX * 16 + x, chunkZ * 16 + z));
        }
    }

    /** Strict reader for the JSON the replies contain: objects, arrays, strings, integers and booleans. */
    private static final class Json {
        private final String text;
        private int position;

        private Json(String text) {
            this.text = text;
        }

        static Object parse(String text) {
            Json json = new Json(text);
            Object value = json.value();
            check(json.position == text.length(), "trailing characters after the JSON value");
            return value;
        }

        private Object value() {
            check(position < text.length(), "unexpected end of JSON");
            char ch = text.charAt(position);
            if (ch == '{') return object();
            if (ch == '[') return array();
            if (ch == '"') return string();
            if (text.startsWith("true", position)) {
                position += 4;
                return Boolean.TRUE;
            }
            if (text.startsWith("false", position)) {
                position += 5;
                return Boolean.FALSE;
            }
            return number();
        }

        private Map<String, Object> object() {
            Map<String, Object> result = new LinkedHashMap<String, Object>();
            position++;
            if (text.charAt(position) == '}') {
                position++;
                return result;
            }
            while (true) {
                String key = string();
                expect(':');
                check(!result.containsKey(key), "duplicate key " + key);
                result.put(key, value());
                if (text.charAt(position) == ',') {
                    position++;
                    continue;
                }
                expect('}');
                return result;
            }
        }

        private List<Object> array() {
            List<Object> result = new ArrayList<Object>();
            position++;
            if (text.charAt(position) == ']') {
                position++;
                return result;
            }
            while (true) {
                result.add(value());
                if (text.charAt(position) == ',') {
                    position++;
                    continue;
                }
                expect(']');
                return result;
            }
        }

        private String string() {
            expect('"');
            StringBuilder out = new StringBuilder();
            while (true) {
                char ch = text.charAt(position++);
                if (ch == '"') return out.toString();
                check(ch >= 0x20, "unescaped control character in a string");
                if (ch != '\\') {
                    out.append(ch);
                    continue;
                }
                char escaped = text.charAt(position++);
                if (escaped == 'n') out.append('\n');
                else if (escaped == 'r') out.append('\r');
                else if (escaped == 't') out.append('\t');
                else if (escaped == 'u') {
                    out.append((char) Integer.parseInt(text.substring(position, position + 4), 16));
                    position += 4;
                } else {
                    check(escaped == '"' || escaped == '\\' || escaped == '/', "invalid escape");
                    out.append(escaped);
                }
            }
        }

        private Long number() {
            int start = position;
            if (text.charAt(position) == '-') position++;
            while (position < text.length() && Character.isDigit(text.charAt(position))) position++;
            check(position > start && !(position == start + 1 && text.charAt(start) == '-'), "invalid JSON value at " + start);
            return Long.valueOf(text.substring(start, position));
        }

        private void expect(char expected) {
            check(position < text.length() && text.charAt(position) == expected, "expected '" + expected + "' at " + position);
            position++;
        }
    }
}
