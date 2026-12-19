package com.festas.ai.bridge;

import com.festas.ai.bridge.BuildService.BuildException;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.Container;
import org.bukkit.block.TileState;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.util.BoundingBox;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

/**
 * Bulk build path for tile-sized stamps (up to {@link StampData#MAX_BLOCKS} blocks per request).
 * <p>
 * The queued {@code build.apply} path validates every block three times and journals it, which limits it to a few
 * hundred blocks per second. A stamp is validated once up front (palette, allowlist, claims per column and
 * section, player markers once per chunk) and then applied in main-thread slices whose time budget follows the
 * measured MSPT. Blocks that may not be changed (claimed, player-built, protected markers, players in the way) are
 * counted as refused and never abort the stamp; stamps are idempotent, so the caller can simply send them again.
 * There is no undo journal: the owner asked for an unrestricted sandbox and the ownership ledger already lets the
 * architect overwrite its own blocks.
 */
final class StampService {
    private static final int MAX_CHUNKS = 128;
    /** Plants that live inside water; solid builds may displace them (like the water itself), clearing never drains. */
    private static final Set<Material> WATER_PLANTS = java.util.EnumSet.of(
            Material.KELP, Material.KELP_PLANT, Material.SEAGRASS, Material.TALL_SEAGRASS);

    private final JavaPlugin plugin;
    private final BridgeConfig config;
    private final ClaimProtectionService claims;
    private final OwnershipLedger ownership;
    private final BuildJournal journal;
    private final Executor journalIo;
    private final Set<String> allowedMaterials;
    private final Set<String> replaceable;
    private final BooleanSupplier paused;
    private final BooleanSupplier otherBuildActive;
    private final AtomicReference<StampRun> active = new AtomicReference<>();
    private volatile long placedBlocks;

    StampService(JavaPlugin plugin, BridgeConfig config, ClaimProtectionService claims, OwnershipLedger ownership,
                 BuildJournal journal, Executor journalIo, Set<String> allowedMaterials, Set<String> replaceable,
                 BooleanSupplier paused, BooleanSupplier otherBuildActive) {
        this.plugin = plugin;
        this.config = config;
        this.claims = claims;
        this.ownership = ownership;
        this.journal = journal;
        this.journalIo = journalIo;
        this.allowedMaterials = allowedMaterials;
        this.replaceable = replaceable;
        this.paused = paused;
        this.otherBuildActive = otherBuildActive;
    }

    boolean busy() {
        return active.get() != null;
    }

    long placed() {
        return placedBlocks;
    }

    void stop() {
        StampRun run = active.getAndSet(null);
        if (run != null) run.cancel("Bridge plugin stopped");
    }

    /** Wall-clock budget per tick for the given average tick time; stamps back off before players would notice. */
    static long budgetNanos(double mspt) {
        if (mspt < 20.0) return 14_000_000L;
        if (mspt < 30.0) return 8_000_000L;
        if (mspt < 40.0) return 4_000_000L;
        if (mspt < 46.0) return 1_500_000L;
        return 500_000L;
    }

    JsonObject handle(JsonObject request) throws BuildException {
        if (!config.buildEnabled()) throw new BuildException("PAUSED", "Bridge builds are disabled by configuration");
        Set<String> expected = Set.of("schemaVersion", "requestId", "jobId", "deadline", "operation", "world", "min",
                "palette", "count", "data");
        if (!request.keySet().equals(expected)) {
            throw new BuildException("DENIED", "Stamp request contains unknown or missing fields");
        }
        if (BuildService.integer(request, "schemaVersion") != 4) {
            throw new BuildException("DENIED", "Unsupported build schema version");
        }
        String requestId = BuildService.uuid(request, "requestId");
        String jobId = BuildService.uuid(request, "jobId");
        Instant deadline = BuildService.deadline(request);
        if (paused.getAsBoolean()) throw new BuildException("PAUSED", "Bridge builds are paused");
        String world = BuildService.string(request, "world");
        int[] min = BuildService.vector(BuildService.array(request, "min"));
        int count = BuildService.integer(request, "count");
        JsonArray paletteJson = BuildService.array(request, "palette");
        if (paletteJson.isEmpty() || paletteJson.size() > StampData.MAX_PALETTE) {
            throw new BuildException("LIMIT", "Stamp palette size is out of range");
        }
        if (count < 1 || count > StampData.MAX_BLOCKS) throw new BuildException("LIMIT", "Stamp block count is out of range");
        String[] palette = new String[paletteJson.size()];
        Set<String> seen = new HashSet<>();
        for (int index = 0; index < palette.length; index++) {
            JsonElement element = paletteJson.get(index);
            if (!element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
                throw new BuildException("DENIED", "Stamp palette entry is invalid");
            }
            String state = element.getAsString();
            boolean clearing = state.equals("minecraft:air");
            if (clearing ? !config.allowClearing() : !BuildRules.isAllowedState(state, allowedMaterials)) {
                throw new BuildException("DENIED", "A stamp block is not in the configured safe allowlist");
            }
            if (!seen.add(state)) throw new BuildException("DENIED", "Stamp palette entries must be unique");
            palette[index] = state;
        }
        StampData data;
        try {
            data = StampData.decode(min[0], min[1], min[2], palette.length, count, BuildService.string(request, "data"));
        } catch (IllegalArgumentException exception) {
            throw new BuildException("DENIED", exception.getMessage());
        }
        if (!config.containsBuildZone(world, data.minX(), data.minY(), data.minZ())
                || !config.containsBuildZone(world, data.maxX(), data.maxY(), data.maxZ())) {
            throw new BuildException("BOUNDS", "A stamp block is outside architect.zone");
        }
        StampRun run = new StampRun(requestId, jobId, deadline, world, data, palette);
        if (otherBuildActive.getAsBoolean() || !active.compareAndSet(null, run)) {
            throw new BuildException("LIMIT", "Another build job is active");
        }
        run.schedule(1L);
        long remaining = Math.min(config.buildTimeoutMs(), deadline.toEpochMilli() - System.currentTimeMillis());
        if (remaining <= 0) return cancelAndGet(run, "Build deadline has expired");
        try {
            return run.result.get(remaining, TimeUnit.MILLISECONDS);
        } catch (TimeoutException exception) {
            return cancelAndGet(run, "Build deadline expired");
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return cancelAndGet(run, "Build worker was interrupted");
        } catch (ExecutionException exception) {
            if (exception.getCause() instanceof BuildException buildException) throw buildException;
            throw new BuildException("INTERNAL", "Build operation failed");
        }
    }

    private JsonObject cancelAndGet(StampRun run, String message) throws BuildException {
        run.cancel(message);
        try {
            return run.result.join();
        } catch (java.util.concurrent.CompletionException exception) {
            if (exception.getCause() instanceof BuildException buildException) throw buildException;
            throw new BuildException("TIMEOUT", message);
        }
    }

    static long chunkKey(int chunkX, int chunkZ) {
        return ((long) chunkZ << 32) | (chunkX & 0xffffffffL);
    }

    private static long pack(int x, int y, int z) {
        return ((long) (x + 33_554_432) << 38) | ((long) (z + 33_554_432) << 12) | (y + 2_048);
    }

    private static long claimKey(int x, int y, int z) {
        return ((long) (x + 33_554_432) << 31) | ((long) (z + 33_554_432) << 5) | ((y >> 4) + 8);
    }

    private final class StampRun {
        private final String requestId;
        private final String jobId;
        private final Instant deadline;
        private final String worldName;
        private final StampData data;
        private final String[] states;
        private final BlockData[] blocks;
        private final boolean[] clearing;
        private final CompletableFuture<JsonObject> result = new CompletableFuture<>();
        private final Map<Long, Chunk> chunks = new HashMap<>();
        private final Set<Long> guarded = new HashSet<>();
        private final Map<Long, Boolean> claimCache = new HashMap<>();
        private final Map<Material, Integer> materialKinds = new HashMap<>();
        private int cursor;
        private int applied;
        private int skipped;
        private int refused;
        private int pendingChunks;
        private boolean started;
        private boolean ready;
        private boolean ticketsReleased;
        private String revision;
        private volatile boolean cancelled;

        private StampRun(String requestId, String jobId, Instant deadline, String worldName, StampData data,
                         String[] states) {
            this.requestId = requestId;
            this.jobId = jobId;
            this.deadline = deadline;
            this.worldName = worldName;
            this.data = data;
            this.states = states;
            this.blocks = new BlockData[states.length];
            this.clearing = new boolean[states.length];
        }

        private void schedule(long ticks) {
            try {
                Bukkit.getScheduler().runTaskLater(plugin, this::tick, ticks);
            } catch (RuntimeException exception) {
                fail(new BuildException("PAUSED", "Bridge plugin is shutting down"));
            }
        }

        private void tick() {
            if (cancelled || result.isDone()) return;
            if (!Instant.now().isBefore(deadline)) {
                fail(new BuildException("TIMEOUT", "Build deadline expired"));
                return;
            }
            if (paused.getAsBoolean() || Bukkit.getTPS()[0] < config.minimumTps()) {
                schedule(20L);
                return;
            }
            World world = Bukkit.getWorld(worldName);
            if (world == null) {
                fail(new BuildException("UNLOADED", "Build world is unavailable"));
                return;
            }
            try {
                if (!started) {
                    start(world);
                    return;
                }
                if (!ready) {
                    schedule(2L);
                    return;
                }
                slice(world);
            } catch (BuildException exception) {
                fail(exception);
            } catch (RuntimeException exception) {
                fail(new BuildException("INTERNAL", "Stamp failed", "unknown"));
            }
        }

        /** Parses the palette on the main thread and requests every chunk the stamp touches. */
        private void start(World world) throws BuildException {
            started = true;
            for (int index = 0; index < states.length; index++) {
                clearing[index] = states[index].equals("minecraft:air");
                BlockData parsed;
                try {
                    parsed = Bukkit.createBlockData(states[index]);
                } catch (IllegalArgumentException exception) {
                    throw new BuildException("DENIED", "Stamp block state is invalid");
                }
                if (!clearing[index]) {
                    String name = parsed.getMaterial().getKey().toString();
                    if (!parsed.getMaterial().isBlock() || parsed.getMaterial().isAir()) {
                        throw new BuildException("DENIED", "Stamp block state is not placeable");
                    }
                    if (BuildRules.isMechanical(name) && !BuildService.isSafeSimpleTile(name)) {
                        throw new BuildException("DENIED", "Interactive block states are forbidden");
                    }
                }
                blocks[index] = parsed;
            }
            Set<Long> required = new HashSet<>();
            Set<Long> ring = new HashSet<>();
            for (int n = 0; n < data.count(); n++) {
                int x = data.x(n);
                int z = data.z(n);
                int chunkX = x >> 4;
                int chunkZ = z >> 4;
                required.add(chunkKey(chunkX, chunkZ));
                int edgeX = (x & 15) == 0 ? -1 : (x & 15) == 15 ? 1 : 0;
                int edgeZ = (z & 15) == 0 ? -1 : (z & 15) == 15 ? 1 : 0;
                if (edgeX != 0) ring.add(chunkKey(chunkX + edgeX, chunkZ));
                if (edgeZ != 0) ring.add(chunkKey(chunkX, chunkZ + edgeZ));
                if (edgeX != 0 && edgeZ != 0) ring.add(chunkKey(chunkX + edgeX, chunkZ + edgeZ));
            }
            if (required.size() > MAX_CHUNKS) throw new BuildException("LIMIT", "Stamp touches too many chunks");
            ring.removeAll(required);
            pendingChunks = required.size() + ring.size();
            for (long key : required) requestChunk(world, key, true);
            for (long key : ring) requestChunk(world, key, false);
            schedule(2L);
        }

        private void requestChunk(World world, long key, boolean generate) {
            int chunkX = (int) key;
            int chunkZ = (int) (key >> 32);
            world.getChunkAtAsync(chunkX, chunkZ, generate).whenComplete((chunk, error) -> {
                try {
                    Bukkit.getScheduler().runTask(plugin, () -> onChunk(key, generate, chunk, error));
                } catch (RuntimeException exception) {
                    result.completeExceptionally(new BuildException("PAUSED", "Bridge plugin is shutting down"));
                }
            });
        }

        private void onChunk(long key, boolean required, Chunk chunk, Throwable error) {
            if (cancelled || result.isDone()) {
                if (chunk != null && required) chunk.removePluginChunkTicket(plugin);
                return;
            }
            if (error != null || chunk == null && required) {
                fail(new BuildException("UNLOADED", "A stamp chunk could not be loaded"));
                return;
            }
            if (chunk != null) {
                if (required) {
                    chunk.addPluginChunkTicket(plugin);
                    chunks.put(key, chunk);
                }
                for (BlockState state : chunk.getTileEntities(false)) {
                    if (!LiveProtection.marker(state)) continue;
                    int x = state.getX();
                    int y = state.getY();
                    int z = state.getZ();
                    if (ownership.isOwned(worldName, x, y, z)) continue;
                    for (int dx = -1; dx <= 1; dx++) {
                        for (int dy = -1; dy <= 1; dy++) {
                            for (int dz = -1; dz <= 1; dz++) guarded.add(pack(x + dx, y + dy, z + dz));
                        }
                    }
                }
            }
            if (--pendingChunks == 0) ready = true;
        }

        private void slice(World world) throws BuildException {
            long startNanos = System.nanoTime();
            long budget = budgetNanos(Bukkit.getAverageTickTime());
            if (LiveProtection.bot(world, config) == null) throw new BuildException("DENIED", "Build actor unavailable");
            ClaimProtectionService.Snapshot snapshot = claims.snapshot();
            String current = snapshot.revision();
            if (current == null || current.isBlank() || current.length() > 128) {
                throw new BuildException("CLAIMS_UNKNOWN", "Claim revision is unavailable");
            }
            if (revision != null && !revision.equals(current)) {
                throw new BuildException("CLAIMS_UNKNOWN", "Claim revision changed during the build");
            }
            revision = current;
            LiveProtection.Bounds bounds = LiveProtection.bounds(world, config);
            List<BoundingBox> occupied = occupiedBoxes(world);
            int processed = 0;
            while (cursor < data.count()) {
                place(world, snapshot, bounds, occupied, cursor);
                cursor++;
                if ((++processed & 15) == 0 && System.nanoTime() - startNanos > budget) break;
            }
            if (cursor < data.count()) {
                schedule(1L);
                return;
            }
            finish();
        }

        /** Boxes of players near the stamp; blocks inside them are refused so nobody is walled in. */
        private List<BoundingBox> occupiedBoxes(World world) {
            List<BoundingBox> boxes = new ArrayList<>();
            BoundingBox area = new BoundingBox(data.minX() - 4, data.minY() - 4, data.minZ() - 4,
                    data.maxX() + 5, data.maxY() + 5, data.maxZ() + 5);
            for (Player player : world.getPlayers()) {
                BoundingBox box = player.getBoundingBox().clone().expand(0.5);
                if (area.overlaps(box)) boxes.add(box);
            }
            return boxes;
        }

        private void place(World world, ClaimProtectionService.Snapshot snapshot, LiveProtection.Bounds bounds,
                           List<BoundingBox> occupied, int n) throws BuildException {
            int x = data.x(n);
            int y = data.y(n);
            int z = data.z(n);
            int index = data.paletteIndex(n);
            BlockData desired = blocks[index];
            if (y < world.getMinHeight() || y >= world.getMaxHeight() || !config.containsBuildZone(worldName, x, y, z)
                    || !bounds.permits(x, x, z, z) || guarded.contains(pack(x, y, z))) {
                refused++;
                return;
            }
            Block block = world.getBlockAt(x, y, z);
            Material material = block.getType();
            boolean wantAir = clearing[index];
            if (wantAir && material.isAir()) {
                skipped++;
                return;
            }
            if (!wantAir && material == desired.getMaterial() && block.getBlockData().equals(desired)) {
                skipped++;
                return;
            }
            if (wantAir && (block.isLiquid() || WATER_PLANTS.contains(material))) {
                skipped++;
                return;
            }
            if (!material.isAir() && !mayReplace(block, material, x, y, z, wantAir)) {
                refused++;
                return;
            }
            for (BoundingBox box : occupied) {
                if (box.getMaxX() > x && box.getMinX() < x + 1.0 && box.getMaxY() > y && box.getMinY() < y + 1.0
                        && box.getMaxZ() > z && box.getMinZ() < z + 1.0) {
                    refused++;
                    return;
                }
            }
            Boolean allowed = claimCache.get(claimKey(x, y, z));
            if (allowed == null) {
                ClaimProtectionAdapter.Status status = snapshot.check(world, x, y, z);
                if (status == ClaimProtectionAdapter.Status.UNKNOWN) {
                    throw new BuildException("CLAIMS_UNKNOWN", "Claim status is unknown");
                }
                allowed = status == ClaimProtectionAdapter.Status.ALLOWED;
                claimCache.put(claimKey(x, y, z), allowed);
            }
            if (!allowed) {
                refused++;
                return;
            }
            if (wantAir) {
                block.setType(Material.AIR, false);
                ownership.remove(worldName, x, y, z);
            } else {
                block.setBlockData(desired, false);
                ownership.record(worldName, x, y, z);
            }
            applied++;
        }

        /** 0 = natural terrain, 1 = replaceable only when the bridge placed it, 2 = never. */
        private int kind(Material material) {
            return materialKinds.computeIfAbsent(material, key -> {
                String name = key.getKey().toString();
                if (BuildRules.isReplaceable(name, replaceable)) return 0;
                return BuildRules.mayReplace(name, replaceable, true, allowedMaterials) ? 1 : 2;
            });
        }

        private boolean mayReplace(Block block, Material material, int x, int y, int z, boolean wantAir) {
            if (wantAir && !config.allowClearing()) return false;
            int kind = kind(material);
            if (kind == 0) return true;
            if (!wantAir && config.displaceWater() && (material == Material.WATER || WATER_PLANTS.contains(material))) {
                return true;
            }
            if (kind != 1 || !config.replaceOwnBuilds() || !ownership.isOwned(worldName, x, y, z)) return false;
            BlockState state = block.getState(false);
            return !(state instanceof TileState || state instanceof Container);
        }

        private void finish() {
            releaseTickets();
            placedBlocks += applied;
            ownership.requestSave(journalIo);
            String finalRevision = revision == null ? "claims-v2-unknown" : revision;
            JsonObject out = new JsonObject();
            out.addProperty("schemaVersion", 2);
            out.addProperty("requestId", requestId);
            out.addProperty("jobId", jobId);
            out.addProperty("status", "completed");
            out.addProperty("appliedBlocks", applied);
            out.addProperty("skippedBlocks", skipped);
            out.addProperty("refusedBlocks", refused);
            out.addProperty("snapshotRevision", finalRevision);
            out.add("error", null);
            int count = applied;
            try {
                journalIo.execute(() -> {
                    try {
                        journal.audit("stamp", jobId, "-", count, finalRevision);
                    } catch (IOException exception) {
                        plugin.getLogger().warning("Stamp completed, but its audit record could not be written.");
                    }
                });
            } catch (RuntimeException ignored) {
                // The plugin is stopping; the stamp itself is already applied.
            }
            if (result.complete(out)) active.compareAndSet(this, null);
        }

        private void releaseTickets() {
            if (ticketsReleased) return;
            ticketsReleased = true;
            for (Chunk chunk : chunks.values()) chunk.removePluginChunkTicket(plugin);
            chunks.clear();
        }

        private void cancel(String reason) {
            cancelled = true;
            fail(new BuildException("PAUSED", reason));
        }

        private void fail(BuildException exception) {
            String worldState = exception.worldState();
            if ("unchanged".equals(worldState) && applied > 0) worldState = "partial";
            BuildException progress = exception.withProgress(applied, skipped + refused, revision, worldState);
            if (result.completeExceptionally(progress)) active.compareAndSet(this, null);
            if (Bukkit.isPrimaryThread()) {
                releaseTickets();
            } else {
                try {
                    Bukkit.getScheduler().runTask(plugin, this::releaseTickets);
                } catch (RuntimeException ignored) {
                    // Paper drops plugin chunk tickets when the plugin is disabled.
                }
            }
        }
    }
}
