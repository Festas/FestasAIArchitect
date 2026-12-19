package com.festas.ai.bridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.block.Biome;
import org.bukkit.plugin.Plugin;
import org.bukkit.scheduler.BukkitRunnable;

import java.nio.file.Path;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Bukkit glue of the world.* requests: region index, macro and column surveys without a nearby bot, and Chunky
 * pre-generation. Everything that can be decided without Bukkit lives in WorldMath.
 */
final class WorldService {
    private static final long INDEX_BUDGET_MS = 5_000L;
    private static final long MACRO_BUDGET_MS = 8_000L;
    private static final long COLUMNS_BUDGET_MS = 9_000L;
    private static final long PREGEN_BUDGET_MS = 5_000L;
    private static final long GRACE_MS = 2_000L;
    private static final long TICK_BUDGET_NANOS = 8_000_000L;

    private final FestasAIBridge plugin;
    private final BridgeConfig config;
    private final ClaimProtectionService claimProtection;
    private final BuildService builds;
    private final Executor mainThread;
    // Only touched on the server thread.
    private boolean pregenAccepted;
    private long lastPregenNanos;

    WorldService(FestasAIBridge plugin, BridgeConfig config, ClaimProtectionService claimProtection,
                 BuildService builds) {
        this.plugin = plugin;
        this.config = config;
        this.claimProtection = claimProtection;
        this.builds = builds;
        this.mainThread = task -> {
            if (Bukkit.isPrimaryThread()) {
                task.run();
                return;
            }
            try {
                Bukkit.getScheduler().runTask(plugin, task);
            } catch (RuntimeException exception) {
                // The plugin is shutting down, so the survey is abandoned anyway.
            }
        };
    }

    /** Runs on a bridge job thread and returns the complete reply document. */
    String handle(JsonObject request) throws WorldMath.WorldException {
        String operation = text(request, "operation");
        if (WorldMath.OP_UNKNOWN.equals(WorldMath.operationOrUnknown(operation))) {
            throw new WorldMath.WorldException("INTERNAL", "Unsupported world operation");
        }
        if (!request.keySet().equals(WorldMath.requestKeys(operation))) {
            throw new WorldMath.WorldException("INTERNAL", "Request fields do not match the contract");
        }
        if (integer(request, "schemaVersion") != 1) {
            throw new WorldMath.WorldException("INTERNAL", "Unsupported request schema");
        }
        String requestId = text(request, "requestId");
        String worldName = text(request, "world");
        if (!worldName.equals(config.world())) {
            throw new WorldMath.WorldException("BOUNDS", "Requested world is not the configured world");
        }
        long deadline = deadline(request);
        long now = System.currentTimeMillis();
        switch (operation) {
            case WorldMath.OP_INDEX:
                return index(requestId, worldName, Math.min(deadline, now + INDEX_BUDGET_MS));
            case WorldMath.OP_MACRO:
                return sweep(new MacroSampler(integer(request, "rx"), integer(request, "rz")),
                        requestId, worldName, Math.min(deadline, now + MACRO_BUDGET_MS));
            case WorldMath.OP_COLUMNS:
                return sweep(new ColumnSampler(integer(request, "minX"), integer(request, "minZ"),
                                integer(request, "maxX"), integer(request, "maxZ"), integer(request, "step")),
                        requestId, worldName, Math.min(deadline, now + COLUMNS_BUDGET_MS));
            case WorldMath.OP_PREGEN:
                return pregen(request, requestId, worldName, Math.min(deadline, now + PREGEN_BUDGET_MS));
            default:
                throw new WorldMath.WorldException("INTERNAL", "Unsupported world operation");
        }
    }

    // ---- world.index ----

    private String index(String requestId, String worldName, long untilMillis) throws WorldMath.WorldException {
        Callable<IndexFacts> task = () -> {
            World world = Bukkit.getWorld(config.world());
            if (world == null) throw new WorldMath.WorldException("UNLOADED", "Requested world is unavailable");
            Location spawn = world.getSpawnLocation();
            return new IndexFacts(world.getWorldFolder().toPath(), spawn.getBlockX(), spawn.getBlockZ(),
                    border(world), chunkyEnabled());
        };
        IndexFacts facts = onMainThread(task, untilMillis);
        WorldMath.RegionIndex regions = WorldMath.buildIndex(facts.folder, facts.spawnX, facts.spawnZ, facts.border);
        return WorldMath.indexJson(requestId, worldName, regions, facts.spawnX, facts.spawnZ,
                facts.border.halfSize(), facts.chunky);
    }

    private static final class IndexFacts {
        private final Path folder;
        private final int spawnX;
        private final int spawnZ;
        private final WorldMath.Border border;
        private final boolean chunky;

        IndexFacts(Path folder, int spawnX, int spawnZ, WorldMath.Border border, boolean chunky) {
            this.folder = folder;
            this.spawnX = spawnX;
            this.spawnZ = spawnZ;
            this.border = border;
            this.chunky = chunky;
        }
    }

    // ---- world.pregen ----

    private String pregen(JsonObject request, String requestId, String worldName, long untilMillis)
            throws WorldMath.WorldException {
        final int x = integer(request, "x");
        final int z = integer(request, "z");
        final int radius = integer(request, "radius");
        WorldMath.checkRadius(radius);
        if (!config.buildEnabled() || builds.paused()) {
            throw new WorldMath.WorldException("PAUSED", "Building is disabled or paused");
        }
        Callable<Boolean> task = () -> {
            World world = Bukkit.getWorld(config.world());
            if (world == null) throw new WorldMath.WorldException("UNLOADED", "Requested world is unavailable");
            if (!border(world).contains(x, z)) {
                throw new WorldMath.WorldException("BOUNDS", "Centre is outside the world border");
            }
            if (!chunkyEnabled()) throw new WorldMath.WorldException("UNLOADED", "Chunky is not installed");
            long now = System.nanoTime();
            if (WorldMath.cooldownActive(pregenAccepted, (now - lastPregenNanos) / 1_000_000L)) {
                throw new WorldMath.WorldException("LIMIT", "pregen cooldown");
            }
            List<String> commands = WorldMath.pregenCommands(world.getName(), x, z, radius);
            pregenAccepted = true;
            lastPregenNanos = now;
            for (String command : commands) {
                if (!Bukkit.dispatchCommand(Bukkit.getConsoleSender(), command)) {
                    throw new WorldMath.WorldException("INTERNAL", "Chunky command failed");
                }
            }
            return Boolean.TRUE;
        };
        onMainThread(task, untilMillis);
        return WorldMath.pregenJson(requestId, worldName, x, z, radius);
    }

    // ---- shared helpers ----

    private static WorldMath.Border border(World world) {
        WorldBorder border = world.getWorldBorder();
        Location center = border.getCenter();
        return new WorldMath.Border(center.getX(), center.getZ(), border.getSize());
    }

    private static boolean chunkyEnabled() {
        Plugin chunky = Bukkit.getPluginManager().getPlugin("Chunky");
        return chunky != null && chunky.isEnabled();
    }

    private <T> T onMainThread(Callable<T> task, long untilMillis) throws WorldMath.WorldException {
        Future<T> future;
        try {
            future = Bukkit.getScheduler().callSyncMethod(plugin, task);
        } catch (RuntimeException exception) {
            throw new WorldMath.WorldException("INTERNAL", "World request could not be scheduled");
        }
        try {
            return awaitMain(future, Math.max(1L, untilMillis - System.currentTimeMillis()));
        } catch (TimeoutException exception) {
            if (future.cancel(false)) throw new WorldMath.WorldException("TIMEOUT", "Server did not answer in time");
        }
        // The task had already started; give it a moment so a pre-generation is never reported as failed.
        try {
            return awaitMain(future, GRACE_MS);
        } catch (TimeoutException exception) {
            throw new WorldMath.WorldException("TIMEOUT", "Server did not answer in time");
        }
    }

    private static <T> T awaitMain(Future<T> future, long waitMillis) throws WorldMath.WorldException, TimeoutException {
        try {
            return future.get(waitMillis, TimeUnit.MILLISECONDS);
        } catch (ExecutionException exception) {
            Throwable cause = exception.getCause();
            if (cause instanceof WorldMath.WorldException) throw (WorldMath.WorldException) cause;
            throw new WorldMath.WorldException("INTERNAL", "World request failed");
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new WorldMath.WorldException("INTERNAL", "World request was interrupted");
        }
    }

    private static String text(JsonObject request, String key) throws WorldMath.WorldException {
        JsonElement element = request.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw new WorldMath.WorldException("INTERNAL", "Request contains an invalid text field");
        }
        return element.getAsString();
    }

    private static int integer(JsonObject request, String key) throws WorldMath.WorldException {
        JsonElement element = request.get(key);
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isNumber()) {
            throw new WorldMath.WorldException("INTERNAL", "Request contains an invalid integer");
        }
        return WorldMath.exactInt(element.getAsDouble());
    }

    private static long deadline(JsonObject request) throws WorldMath.WorldException {
        try {
            return Instant.parse(text(request, "deadline")).toEpochMilli();
        } catch (DateTimeParseException | ArithmeticException exception) {
            throw new WorldMath.WorldException("INTERNAL", "Request deadline is invalid");
        }
    }

    // ---- chunk sweeps (world.macro and world.columns) ----

    private String sweep(Sampler sampler, String requestId, String worldName, long untilMillis)
            throws WorldMath.WorldException {
        Sweep sweep = new Sweep(sampler, untilMillis);
        try {
            sweep.runTaskTimer(plugin, 0L, 1L);
        } catch (RuntimeException exception) {
            throw new WorldMath.WorldException("INTERNAL", "World survey could not be scheduled");
        }
        long waitMillis = Math.max(1L, untilMillis - System.currentTimeMillis()) + GRACE_MS;
        try {
            sweep.done().get(waitMillis, TimeUnit.MILLISECONDS);
        } catch (TimeoutException exception) {
            sweep.abandon();
            throw new WorldMath.WorldException("TIMEOUT", "World survey timed out");
        } catch (ExecutionException exception) {
            Throwable cause = exception.getCause();
            if (cause instanceof WorldMath.WorldException) throw (WorldMath.WorldException) cause;
            throw new WorldMath.WorldException("INTERNAL", "World survey failed");
        } catch (InterruptedException exception) {
            sweep.abandon();
            Thread.currentThread().interrupt();
            throw new WorldMath.WorldException("INTERNAL", "World survey was interrupted");
        }
        return sampler.json(requestId, worldName);
    }

    /** One survey: which chunks to read, how to sample each one, and how to pack the result. */
    private interface Sampler {
        /** Server thread: validates the request against the live world and prepares the result. */
        void begin(World world) throws WorldMath.WorldException;

        int total();

        /** Chunks that may be loading at the same time. */
        int wave();

        int chunkX(int index);

        int chunkZ(int index);

        /** Server thread: the chunk is loaded for the duration of the call. */
        void sample(int index, Chunk chunk);

        /** Server thread: the chunk does not exist, so it has never been generated. */
        void missing(int index);

        /** Job thread, after the sweep completed. */
        String json(String requestId, String worldName);
    }

    /**
     * Drives one Sampler from the server thread: loads at most wave chunks at a time without generating them (and
     * without keeping any loaded), samples each in its load callback and stops at the deadline.
     */
    private final class Sweep extends BukkitRunnable {
        private final Sampler sampler;
        private final long untilMillis;
        private final CompletableFuture<Void> done = new CompletableFuture<Void>();
        private World world;
        private int next;
        private int outstanding;
        private boolean warned;
        private volatile boolean closed;

        Sweep(Sampler sampler, long untilMillis) {
            this.sampler = sampler;
            this.untilMillis = untilMillis;
        }

        CompletableFuture<Void> done() {
            return done;
        }

        /** Job thread gave up: results that arrive later are dropped. */
        void abandon() {
            closed = true;
        }

        @Override
        public void run() {
            if (closed) {
                cancel();
                return;
            }
            try {
                if (world == null) begin();
                if (System.currentTimeMillis() >= untilMillis) {
                    finish(null);
                    return;
                }
                pump();
                if (next >= sampler.total() && outstanding == 0) finish(null);
            } catch (WorldMath.WorldException exception) {
                finish(exception);
            } catch (RuntimeException | LinkageError exception) {
                finish(new WorldMath.WorldException("INTERNAL", "World survey failed"));
            }
        }

        private void begin() throws WorldMath.WorldException {
            World found = Bukkit.getWorld(config.world());
            if (found == null) throw new WorldMath.WorldException("UNLOADED", "Requested world is unavailable");
            sampler.begin(found);
            if (!(Bukkit.getTPS()[0] >= config.minimumTps())) {
                throw new WorldMath.WorldException("LIMIT", "Survey deferred because server TPS is low");
            }
            world = found;
        }

        private void pump() {
            long started = System.nanoTime();
            while (next < sampler.total() && outstanding < sampler.wave()) {
                if (System.nanoTime() - started > TICK_BUDGET_NANOS) return;
                launch(next++);
            }
        }

        private void launch(final int index) {
            outstanding++;
            try {
                CompletableFuture<Chunk> chunk = world.getChunkAtAsync(sampler.chunkX(index), sampler.chunkZ(index), false);
                chunk.whenCompleteAsync((loaded, failure) -> arrive(index, loaded, failure), mainThread);
            } catch (RuntimeException exception) {
                arrive(index, null, exception);
            }
        }

        private void arrive(int index, Chunk chunk, Throwable failure) {
            outstanding--;
            if (closed || failure != null) return;
            if (chunk == null) {
                sampler.missing(index);
                return;
            }
            try {
                sampler.sample(index, chunk);
            } catch (RuntimeException | LinkageError exception) {
                if (!warned) {
                    warned = true;
                    plugin.getLogger().warning("A world survey could not read a chunk.");
                }
            }
        }

        private void finish(WorldMath.WorldException error) {
            closed = true;
            if (error == null) done.complete(null);
            else done.completeExceptionally(error);
            try {
                cancel();
            } catch (IllegalStateException exception) {
                // Not registered with the scheduler yet; the next run() sees closed and cancels.
            }
        }
    }

    /** ChunkView over one ChunkSnapshot; blocks and biomes are classified once per kind. */
    private static final class SnapshotView implements WorldMath.ChunkView {
        private final WorldMath.BiomeRegistry biomes;
        private final Map<Material, Integer> codes = new HashMap<Material, Integer>();
        private ChunkSnapshot snapshot;
        private Material lastMaterial;
        private int lastCode;
        private Biome lastBiome;
        private int lastBiomeId;

        SnapshotView(WorldMath.BiomeRegistry biomes) {
            this.biomes = biomes;
        }

        void use(ChunkSnapshot next) {
            snapshot = next;
        }

        void release() {
            snapshot = null;
        }

        @Override
        public int kindAt(int x, int y, int z) {
            Material material = snapshot.getBlockType(x, y, z);
            if (material == lastMaterial) return lastCode;
            Integer code = codes.get(material);
            if (code == null) {
                code = Integer.valueOf(WorldMath.classify(material.name()));
                codes.put(material, code);
            }
            lastMaterial = material;
            lastCode = code.intValue();
            return lastCode;
        }

        @Override
        public int topY(int x, int z) {
            return snapshot.getHighestBlockYAt(x, z);
        }

        @Override
        public int biomeAt(int x, int y, int z) {
            Biome biome = snapshot.getBiome(x, y, z);
            if (biome != lastBiome) {
                lastBiomeId = biomes.idOf(biome.getKey().toString());
                lastBiome = biome;
            }
            return lastBiomeId;
        }
    }

    // ---- world.macro ----

    private final class MacroSampler implements Sampler {
        private final int rx;
        private final int rz;
        private final WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        private final WorldMath.MacroGrid grid = new WorldMath.MacroGrid(biomes);
        private final WorldMath.CellStats stats = new WorldMath.CellStats();
        private final WorldMath.Scan scan = new WorldMath.Scan();
        private final SnapshotView view = new SnapshotView(biomes);
        private World world;
        private int minY;
        private int maxY;
        private ClaimProtectionService.Snapshot claims;

        MacroSampler(int rx, int rz) {
            this.rx = rx;
            this.rz = rz;
        }

        @Override
        public void begin(World live) throws WorldMath.WorldException {
            WorldMath.checkRegion(rx, rz, border(live));
            minY = live.getMinHeight();
            maxY = live.getMaxHeight() - 1;
            claims = claimProtection.snapshot();
            world = live;
        }

        @Override
        public int total() {
            return WorldMath.MACRO_CELLS;
        }

        @Override
        public int wave() {
            return WorldMath.MAX_WAVE;
        }

        @Override
        public int chunkX(int index) {
            return WorldMath.macroChunkX(rx, index % WorldMath.MACRO_N);
        }

        @Override
        public int chunkZ(int index) {
            return WorldMath.macroChunkZ(rz, index / WorldMath.MACRO_N);
        }

        @Override
        public void sample(int index, Chunk chunk) {
            view.use(chunk.getChunkSnapshot(true, true, false, false));
            try {
                WorldMath.sampleMacroCell(view, minY, maxY, scan, stats);
            } finally {
                view.release();
            }
            ClaimProtectionAdapter.Status status = claims.check(
                    world, chunkX(index) * 16 + 8, stats.ground(), chunkZ(index) * 16 + 8);
            grid.sampled(index, stats, claimCode(status));
        }

        @Override
        public void missing(int index) {
            grid.missing(index);
        }

        @Override
        public String json(String requestId, String worldName) {
            return WorldMath.macroJson(requestId, worldName, grid);
        }
    }

    private static int claimCode(ClaimProtectionAdapter.Status status) {
        if (status == ClaimProtectionAdapter.Status.ALLOWED) return 0;
        if (status == ClaimProtectionAdapter.Status.PROTECTED) return 1;
        return 2;
    }

    // ---- world.columns ----

    private final class ColumnSampler implements Sampler {
        private final int minX;
        private final int minZ;
        private final int maxX;
        private final int maxZ;
        private final int step;
        private final WorldMath.BiomeRegistry biomes = new WorldMath.BiomeRegistry();
        private final WorldMath.Scan scan = new WorldMath.Scan();
        private final SnapshotView view = new SnapshotView(biomes);
        private WorldMath.ColumnWindow window;
        private WorldMath.ColumnGrid grid;
        private int wave;
        private int minY;
        private int maxY;

        ColumnSampler(int minX, int minZ, int maxX, int maxZ, int step) {
            this.minX = minX;
            this.minZ = minZ;
            this.maxX = maxX;
            this.maxZ = maxZ;
            this.step = step;
        }

        @Override
        public void begin(World live) throws WorldMath.WorldException {
            window = WorldMath.columnWindow(minX, minZ, maxX, maxZ, step, border(live));
            grid = new WorldMath.ColumnGrid(biomes, window.columns());
            wave = WorldMath.waveSize(step);
            minY = live.getMinHeight();
            maxY = live.getMaxHeight() - 1;
        }

        @Override
        public int total() {
            return window.chunkCount();
        }

        @Override
        public int wave() {
            return wave;
        }

        @Override
        public int chunkX(int index) {
            return window.chunkXAt(index);
        }

        @Override
        public int chunkZ(int index) {
            return window.chunkZAt(index);
        }

        @Override
        public void sample(int index, Chunk chunk) {
            view.use(chunk.getChunkSnapshot(true, true, false, false));
            try {
                WorldMath.sampleColumns(view, window, chunkX(index), chunkZ(index), minY, maxY, scan, grid);
            } finally {
                view.release();
            }
        }

        @Override
        public void missing(int index) {
            // Columns of a chunk that does not exist simply stay unknown.
        }

        @Override
        public String json(String requestId, String worldName) {
            return WorldMath.columnsJson(requestId, worldName, window, grid);
        }
    }
}
