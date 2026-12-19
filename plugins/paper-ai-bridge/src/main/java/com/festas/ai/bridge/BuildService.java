package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.Container;
import org.bukkit.block.TileState;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.structure.StructureRotation;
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
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;

final class BuildService {
    private final JavaPlugin plugin;
    private final BridgeConfig config;
    private final ClaimProtectionService claims;
    private final BuildJournal journal;
    private final OwnershipLedger ownership;
    private final Set<String> allowedMaterials;
    private final Set<String> replaceable;
    private long nanosPerBlock = 50_000;
    private long peakSliceNanos;
    private long placedBlocks;
    private final ExecutorService journalIo = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "festas-paper-build-journal");
        thread.setDaemon(true);
        return thread;
    });
    private final ExecutorService commandIo = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "festas-paper-build-command");
        thread.setDaemon(true);
        return thread;
    });
    private final AtomicReference<BuildRun> active = new AtomicReference<>();
    private final StampService stamps;
    private volatile boolean paused;
    private volatile long pauseRevision;

    BuildService(JavaPlugin plugin, BridgeConfig config, ClaimProtectionService claims) {
        this.plugin = plugin;
        this.config = config;
        this.claims = claims;
        this.allowedMaterials = config.buildEnabled() ? BuildRules.normalizeAllowedMaterials(config.allowedBuildMaterials()) : Set.of();
        this.replaceable = config.buildEnabled() ? BuildRules.normalizeReplaceableMaterials(config.replaceableBuildMaterials()) : Set.of();
        this.journal = new BuildJournal(plugin.getDataFolder().toPath());
        this.ownership = new OwnershipLedger(plugin.getDataFolder().toPath().resolve("ownership"),
                OwnershipLedger.DEFAULT_MAX_POSITIONS, plugin.getLogger()::warning);
        this.stamps = new StampService(plugin, config, claims, ownership, journal, journalIo, allowedMaterials,
                replaceable, () -> paused, () -> active.get() != null);
        this.paused = true;
        long startupRevision = pauseRevision;
        journalIo.execute(() -> {
            boolean persisted = journal.readPaused();
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (pauseRevision == startupRevision) paused = persisted;
            });
        });
        journalIo.execute(() -> {
            try {
                ownership.initialize(journal);
            } catch (IOException | RuntimeException exception) {
                plugin.getLogger().warning("Ownership ledger could not be initialized; own builds stay protected.");
            }
        });
    }

    JsonObject handle(JsonObject request) throws BuildException {
        String operation = string(request, "operation");
        if ("build.apply".equals(operation)) {
            return integer(request, "schemaVersion") == 3 ? finishSite(request) : apply(request);
        }
        if ("build.stamp".equals(operation)) return stamps.handle(request);
        if ("build.undo".equals(operation)) return undo(request);
        throw new BuildException("INTERNAL", "Unsupported build operation");
    }

    /** Revokes bridge ownership for blocks changed by players or the world; main-thread safe, persisted async. */
    void revokeOwnership(Iterable<Block> blocks) {
        boolean changed = false;
        for (Block block : blocks) {
            changed |= ownership.remove(block.getWorld().getName(), block.getX(), block.getY(), block.getZ());
        }
        if (changed) ownership.requestSave(journalIo);
    }

    boolean paused() {
        return paused;
    }

    String status() {
        BuildRun run = active.get();
        double mspt = Bukkit.getAverageTickTime();
        World world = Bukkit.getWorld(config.world());
        return "Architect build bridge is " + (paused ? "paused" : "running")
                + (run == null ? "; no active job." : "; active job " + run.jobId() + ".")
                + " bot_in_survival=" + (world != null && LiveProtection.bot(world, config) != null)
                + " bridge_perf=mspt_us:" + Math.round(mspt * 1_000) + " tps_100:" + Math.round(Bukkit.getTPS()[0] * 100)
                + " next_slice:" + sliceSize(config.maxBuildBlocksPerTick(), nanosPerBlock, mspt)
                + " placed:" + placedBlocks + " peak_slice_us:" + peakSliceNanos / 1_000 + " stamped:" + stamps.placed();
    }

    CompletableFuture<Void> setPaused(boolean value) {
        paused = true;
        long revision = ++pauseRevision;
        CompletableFuture<Void> result = new CompletableFuture<>();
        journalIo.execute(() -> {
            try {
                journal.writePaused(value);
                Bukkit.getScheduler().runTask(plugin, () -> {
                    if (pauseRevision == revision) paused = value;
                    result.complete(null);
                });
            } catch (IOException | RuntimeException exception) {
                result.completeExceptionally(exception);
            }
        });
        return result;
    }

    CompletableFuture<JsonObject> undoFromCommand(String jobId) {
        CompletableFuture<JsonObject> result = new CompletableFuture<>();
        commandIo.execute(() -> {
            try {
                JsonObject job = journal.readJob(jobId);
                if (job == null) throw new BuildException("NOT_FOUND", "Build journal was not found");
                JsonObject request = new JsonObject();
                request.addProperty("schemaVersion", 2);
                request.addProperty("requestId", UUID.randomUUID().toString());
                request.addProperty("deadline", Instant.now().plusMillis(config.buildTimeoutMs()).toString());
                request.addProperty("operation", "build.undo");
                request.addProperty("jobId", jobId);
                result.complete(undo(request));
            } catch (Exception exception) {
                result.completeExceptionally(exception);
            }
        });
        return result;
    }

    void stop() {
        stamps.stop();
        BuildRun run = active.getAndSet(null);
        if (run != null) run.cancel("Bridge plugin stopped");
        journalIo.shutdownNow();
        commandIo.shutdownNow();
        try {
            ownership.flush();
        } catch (IOException | RuntimeException exception) {
            plugin.getLogger().warning("Ownership ledger could not be persisted on shutdown.");
        }
    }

    private JsonObject finishSite(JsonObject request) throws BuildException {
        if (!config.buildEnabled() || !config.livingDetails() || paused) {
            throw new BuildException("PAUSED", "Living details disabled");
        }
        requireKeys(request, "schemaVersion", "requestId", "jobId", "deadline", "operation", "world", "details");
        String world = string(request, "world");
        JsonArray items = array(request, "details");
        if (items.isEmpty() || items.size() > 32) throw new BuildException("LIMIT", "Invalid detail batch size");
        List<LivingDetail> details = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (JsonElement item : items) {
            if (!item.isJsonObject()) throw new BuildException("DENIED", "Invalid site detail");
            LivingDetail detail = LivingDetail.parse(item.getAsJsonObject());
            if (!seen.add(detail.kind() + ":" + detail.x() + ":" + detail.y() + ":" + detail.z())) {
                throw new BuildException("DENIED", "Duplicate site detail");
            }
            details.add(detail);
        }
        BuildRun run = new BuildRun(uuid(request, "requestId"), uuid(request, "jobId"), null, deadline(request),
                world, List.of(), false, 0);
        run.details = List.copyOf(details);
        return run(run);
    }

    private JsonObject apply(JsonObject request) throws BuildException {
        if (!config.buildEnabled()) throw new BuildException("PAUSED", "Bridge builds are disabled by configuration");
        requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "jobId", "planHash",
                "world", "origin", "rotation", "blocks");
        String requestId = uuid(request, "requestId");
        String jobId = uuid(request, "jobId");
        String planHash = string(request, "planHash");
        if (!planHash.matches("[a-f0-9]{64}")) throw new BuildException("DENIED", "Plan hash is invalid");
        Instant deadline = deadline(request);
        if (paused) throw new BuildException("PAUSED", "Bridge builds are paused");
        BuildPlan plan = parsePlan(request, jobId, planHash);

        JsonObject existing = journalRead(jobId);
        if (existing != null) {
            if (!planHash.equals(existing.get("planHash").getAsString())
                    || !plan.world().equals(existing.get("world").getAsString())) {
                throw new BuildException("CONFLICT", "Build job ID is already bound to another plan");
            }
            if ("completed".equals(existing.get("status").getAsString())) {
                return completed(requestId, jobId, existing.get("appliedBlocks").getAsInt(),
                        existing.get("skippedBlocks").getAsInt(), existing.get("snapshotRevision").getAsString());
            }
            throw new BuildException("CONFLICT", "Build job has an incomplete journal; undo or inspect it before retrying");
        }
        BuildRun run = new BuildRun(requestId, jobId, planHash, deadline, plan.world(), plan.targets(), false,
                plan.rotation());
        reserve(run);
        try {
            JsonObject current = journalRead(jobId);
            if (current != null) {
                active.compareAndSet(run, null);
                if (!planHash.equals(current.get("planHash").getAsString())
                        || !plan.world().equals(current.get("world").getAsString())) {
                    throw new BuildException("CONFLICT", "Build job ID is already bound to another plan");
                }
                if ("completed".equals(current.get("status").getAsString())) {
                    return completed(requestId, jobId, current.get("appliedBlocks").getAsInt(),
                            current.get("skippedBlocks").getAsInt(), current.get("snapshotRevision").getAsString());
                }
                throw new BuildException("CONFLICT",
                        "Build job has an incomplete journal; undo or inspect it before retrying");
            }
            journalRun(() -> journal.createJob(jobId, planHash, plan.world()));
        } catch (BuildException exception) {
            active.compareAndSet(run, null);
            throw exception;
        }
        return execute(run);
    }

    private JsonObject undo(JsonObject request) throws BuildException {
        requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "jobId");
        String requestId = uuid(request, "requestId");
        String jobId = uuid(request, "jobId");
        Instant deadline = deadline(request);
        if (!paused) throw new BuildException("PAUSED", "Pause the build bridge before undoing a job");

        BuildRun current = active.getAndSet(null);
        if (current != null) current.cancel("Build paused for undo");
        JsonObject job = journalRead(jobId);
        if (job == null) throw new BuildException("NOT_FOUND", "Build journal was not found");
        String planHash = job.get("planHash").getAsString();
        String world = job.get("world").getAsString();
        if ("undone".equals(job.get("status").getAsString())) {
            return completed(requestId, jobId, 0, 0, "undo-complete");
        }
        List<BuildBatch> batches = new ArrayList<>();
        List<JsonArray> storedBatches = BuildJournal.batches(job);
        for (int batchIndex = storedBatches.size() - 1; batchIndex >= 0; batchIndex -= 1) {
            JsonArray stored = storedBatches.get(batchIndex);
            List<Target> targets = new ArrayList<>();
            for (int index = stored.size() - 1; index >= 0; index -= 1) {
                JsonObject block = stored.get(index).getAsJsonObject();
                targets.add(new Target(block.get("x").getAsInt(), block.get("y").getAsInt(),
                        block.get("z").getAsInt(), block.get("before").getAsString(),
                        block.get("after").getAsString()));
            }
            batches.add(new BuildBatch(targets));
        }
        if (batches.isEmpty()) {
            journalRun(() -> journal.markUndone(jobId, planHash));
            return completed(requestId, jobId, 0, 0, "undo-complete");
        }
        List<Target> targets = batches.stream().flatMap(batch -> batch.targets().stream()).toList();
        return run(new BuildRun(requestId, jobId, planHash, deadline, world, targets, true, 0));
    }

    private JsonObject run(BuildRun run) throws BuildException {
        reserve(run);
        return execute(run);
    }

    private void reserve(BuildRun run) throws BuildException {
        if (stamps.busy() || !active.compareAndSet(null, run)) throw new BuildException("LIMIT", "Another build job is active");
    }

    private JsonObject execute(BuildRun run) throws BuildException {
        run.schedule(1L);
        long remaining = Math.min(config.buildTimeoutMs(), run.deadline().toEpochMilli() - System.currentTimeMillis());
        if (remaining <= 0) {
            return cancelAndGet(run, "Build deadline has expired");
        }
        try {
            return run.result().get(remaining, TimeUnit.MILLISECONDS);
        } catch (TimeoutException exception) {
            return cancelAndGet(run, "Build deadline expired");
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return cancelAndGet(run, "Build worker was interrupted");
        } catch (ExecutionException exception) {
            Throwable cause = exception.getCause();
            if (cause instanceof BuildException buildException) throw buildException;
            throw new BuildException("INTERNAL", "Build operation failed");
        }
    }

    private JsonObject cancelAndGet(BuildRun run, String message) throws BuildException {
        run.cancel(message);
        try {
            return run.result().join();
        } catch (java.util.concurrent.CompletionException exception) {
            Throwable cause = exception.getCause();
            if (cause instanceof BuildException buildException) throw buildException;
            throw new BuildException("TIMEOUT", message);
        }
    }

    private BuildPlan parsePlan(JsonObject request, String jobId, String planHash) throws BuildException {
        String world = string(request, "world");
        JsonArray originJson = array(request, "origin");
        if (originJson.size() != 3) throw new BuildException("DENIED", "Build origin must contain three coordinates");
        int[] origin = vector(originJson);
        int rotation = integer(request, "rotation");
        if (rotation != 0 && rotation != 90 && rotation != 180 && rotation != 270) {
            throw new BuildException("DENIED", "Build rotation is invalid");
        }
        JsonArray blocksJson = array(request, "blocks");
        if (blocksJson.isEmpty() || blocksJson.size() > config.maxBlocksPerRequest()) {
            throw new BuildException("LIMIT", "Build block count exceeds its configured limit");
        }
        Set<String> seen = new HashSet<>();
        List<Target> targets = new ArrayList<>(blocksJson.size());
        List<int[]> positions = new ArrayList<>(blocksJson.size());
        for (JsonElement element : blocksJson) {
            if (!element.isJsonObject()) throw new BuildException("DENIED", "Build block entry is invalid");
            JsonObject block = element.getAsJsonObject();
            String expected = null;
            if (block.has("expectedMaterial")) {
                requireKeys(block, "position", "state", "expectedMaterial");
                expected = string(block, "expectedMaterial");
                if (expected.length() > 128 || !expected.matches("minecraft:[a-z0-9_]+")) {
                    throw new BuildException("DENIED", "Invalid expected material");
                }
            } else requireKeys(block, "position", "state");
            int[] local = vector(array(block, "position"));
            String state = string(block, "state");
            boolean clearing = config.allowClearing() && state.equals("minecraft:air");
            if (!clearing && !BuildRules.isAllowedState(state, allowedMaterials)) {
                throw new BuildException("DENIED", "A requested block is not in the configured safe allowlist");
            }
            long[] rotated = BuildRules.rotate(local[0], local[2], rotation);
            int x = coordinate((long) origin[0] + rotated[0]);
            int y = coordinate((long) origin[1] + local[1]);
            int z = coordinate((long) origin[2] + rotated[1]);
            if (!BuildRules.withinZone(config, world, x, y, z)) {
                throw new BuildException("BOUNDS", "A requested block is outside architect.zone");
            }
            String key = x + "," + y + "," + z;
            if (!seen.add(key)) throw new BuildException("DENIED", "Build contains duplicate target positions");
            targets.add(new Target(x, y, z, state, expected));
            positions.add(new int[]{x, y, z});
        }
        if (BuildRules.volume(positions) > config.maxBuildVolume()) {
            throw new BuildException("LIMIT", "Build volume exceeds its configured limit");
        }
        return new BuildPlan(world, targets, rotation);
    }

    private Player validateBatch(BuildRun run, List<Target> batch, World world) throws BuildException {
        if (!(Bukkit.getTPS()[0] >= config.minimumTps())) throw new BuildException("TPS", "Server TPS is below the build threshold");
        Player bot = LiveProtection.bot(world, config);
        if (!config.buildEnabled() || bot == null) throw new BuildException("DENIED", "Build actor unavailable");
        LiveProtection.Bounds bounds = LiveProtection.bounds(world, config);
        for (Player player : world.getPlayers()) {
            if (run.intersects(player.getBoundingBox())) {
                throw new BuildException("PLAYER_PRESENT", "A player is inside the build volume");
            }
        }
        ClaimProtectionService.Snapshot claimSnapshot = claims.snapshot();
        String revision = claimSnapshot.revision();
        if (revision == null || revision.isBlank() || revision.length() > 128) {
            throw new BuildException("CLAIMS_UNKNOWN", "Claim revision is unavailable");
        }
        if (run.snapshotRevision() != null && !run.snapshotRevision().equals(revision)) {
            throw new BuildException("CLAIMS_UNKNOWN", "Claim revision changed during the build");
        }
        run.snapshotRevision(revision);
        List<ClaimProtectionAdapter.Status> batchClaims = new ArrayList<>(batch.size());
        for (Target target : batch) {
            if (!config.containsBuildZone(world.getName(), target.x(), target.y(), target.z())
                    || !bounds.permits(target.x(), target.x(), target.z(), target.z())
                    || !LiveProtection.withinReach(bot, target.x(), target.y(), target.z(), config.buildReach())) {
                throw new BuildException("BOUNDS", "A build block is outside architect.zone");
            }
            if (!world.isChunkLoaded(Math.floorDiv(target.x(), 16), Math.floorDiv(target.z(), 16))) {
                throw new BuildException("UNLOADED", "A target chunk is not loaded");
            }
            if (target.y() < world.getMinHeight() || target.y() >= world.getMaxHeight()) {
                throw new BuildException("BOUNDS", "A target block is outside world height");
            }
            ClaimProtectionAdapter.Status status = LiveProtection.check(claimSnapshot, world, target.x(), target.y(), target.z());
            batchClaims.add(status);
        }
        if (BuildRules.hasUnknownClaim(batchClaims)) {
            throw new BuildException("CLAIMS_UNKNOWN", "Claim status is unknown");
        }
        if (!BuildRules.allClaimsAllowed(batchClaims)) {
            throw new BuildException("DENIED", "Claim protection denied a target block");
        }
        for (Target target : batch) {
            Block block = world.getBlockAt(target.x(), target.y(), target.z());
            String current = block.getBlockData().getAsString();
            // A removal is conditional even for natural material. Recheck here and after journal I/O.
            if (!run.undo() && target.beforeState() != null && !current.equals(target.state())
                    && !block.getType().getKey().toString().equals(target.beforeState())) {
                throw new BuildException("CONFLICT", "Removal target changed");
            }
            if (run.undo()) {
                if (BuildRules.undoDecision(current, target.state(), target.beforeState())
                        == BuildRules.UndoDecision.CONFLICT) {
                    throw new BuildException("CONFLICT", "Current block does not match the journaled build state");
                }
                if (!isJournalAir(target.state()) && !BuildRules.isReplaceable(target.state(), replaceable)
                        && !BuildRules.displacesWater(target.state(), target.beforeState())) {
                    validateDesiredState(run, target.state());
                }
                continue;
            } else if (!current.equals(target.state()) && !block.getType().isAir()) {
                BlockState state = block.getState();
                boolean blockEntity = state instanceof TileState
                        || state instanceof Container container && !container.getInventory().isEmpty();
                boolean owned = config.replaceOwnBuilds() && !blockEntity
                        && ownership.isOwned(world.getName(), target.x(), target.y(), target.z());
                boolean mayReplace = BuildRules.mayReplace(current, replaceable, owned, allowedMaterials)
                        || (config.displaceWater() && BuildRules.displacesWater(current, target.state()));
                if (config.worldBorderMode() && !mayReplace) {
                    throw new BuildException("CONFLICT", "World border builds require air or natural terrain");
                }
                if (state instanceof Container container && !container.getInventory().isEmpty()) {
                    throw new BuildException("DENIED", "Build cannot replace a non-empty container");
                }
                if (state instanceof TileState) {
                    throw new BuildException("DENIED", "Build cannot replace block-entity data");
                }
                if (!mayReplace) {
                    throw new BuildException("CONFLICT",
                            "Build may only place into air, an identical block or replaceable terrain");
                }
            } else if (BuildRules.isAir(target.state())) {
                continue;
            }
            validateDesiredState(run, target.state());
        }
        return bot;
    }

    private void validateDesiredState(BuildRun run, String state) throws BuildException {
        if (run.validated.containsKey(state)) return;
        try {
            BlockData data = Bukkit.createBlockData(state);
            if (isJournalAir(state)) return;
            if (!data.getMaterial().isBlock() || data.getMaterial().isAir()) {
                throw new BuildException("DENIED", "Build block state is not placeable");
            }
            String name = data.getMaterial().getKey().toString();
            if (state.contains("waterlogged=true")) throw new BuildException("DENIED", "Waterlogged blocks are forbidden");
            if (!BuildRules.isAllowedState(state, allowedMaterials)) {
                throw new BuildException("DENIED", "Build block state is outside the configured allowlist");
            }
            // Bukkit marks stairs, fences and similar decor as "interactable"; the admin allowlist is the
            // authority, plus a hard denylist for redstone and mechanically interactive blocks.
            if (BuildRules.isMechanical(name) && !isSafeSimpleTile(name)) {
                throw new BuildException("DENIED", "Interactive block states are forbidden");
            }
            run.validated.put(state, data);
        } catch (IllegalArgumentException exception) {
            throw new BuildException("DENIED", "Build block state is invalid");
        }
    }

    static int sliceSize(int ceiling, long costNanos, double mspt) {
        long target = mspt < 40.0 ? 2_000_000L : mspt < 46.0 ? 1_000_000L : 400_000L;
        return (int) Math.max(1, Math.min(ceiling, target / Math.max(1L, costNanos)));
    }

    private void measureSlice(long start, int size) {
        long elapsed = System.nanoTime() - start;
        peakSliceNanos = Math.max(peakSliceNanos, elapsed);
        long measured = Math.max(1L, elapsed / size);
        nanosPerBlock = measured > nanosPerBlock ? measured : (7 * nanosPerBlock + measured) / 8;
    }

    /** Storage-free, redstone-free workstations used as interior furniture. */
    static final Set<String> FURNITURE_WORKSTATIONS = Set.of(
            "minecraft:crafting_table", "minecraft:cartography_table", "minecraft:fletching_table",
            "minecraft:smithing_table", "minecraft:loom", "minecraft:stonecutter", "minecraft:grindstone",
            "minecraft:anvil", "minecraft:cauldron");

    static boolean isSafeSimpleTile(String material) {
        return FURNITURE_WORKSTATIONS.contains(material) || material.endsWith("_sign") || material.endsWith("_wall_sign")
                || material.endsWith("_banner") || material.endsWith("_wall_banner")
                || material.endsWith("_torch") || material.endsWith("_lantern")
                || material.endsWith("_door") || material.endsWith("_trapdoor")
                || material.endsWith("_fence_gate") || material.equals("minecraft:flower_pot")
                || material.equals("minecraft:torch") || material.equals("minecraft:lantern")
                || Set.of("minecraft:glowstone", "minecraft:sea_lantern", "minecraft:redstone_lamp",
                        "minecraft:shroomlight").contains(material);
    }

    private static boolean isJournalAir(String state) {
        return state.equals("minecraft:air") || state.equals("minecraft:cave_air") || state.equals("minecraft:void_air");
    }

    private JsonObject journalRead(String jobId) throws BuildException {
        try {
            return journalIo.submit(() -> journal.readJob(jobId)).get(config.buildTimeoutMs(), TimeUnit.MILLISECONDS);
        } catch (Exception exception) {
            throw new BuildException("JOURNAL", "Build journal could not be read");
        }
    }

    private void journalRun(IoOperation operation) throws BuildException {
        try {
            journalIo.submit((java.util.concurrent.Callable<Void>) () -> {
                operation.run();
                return null;
            }).get(config.buildTimeoutMs(), TimeUnit.MILLISECONDS);
        } catch (Exception exception) {
            throw new BuildException("JOURNAL", "Build journal could not be persisted");
        }
    }

    private JsonObject completed(String requestId, String jobId, int applied, int skipped, String revision) {
        JsonObject result = new JsonObject();
        result.addProperty("schemaVersion", 2);
        result.addProperty("requestId", requestId);
        result.addProperty("jobId", jobId);
        result.addProperty("status", "completed");
        result.addProperty("appliedBlocks", applied);
        result.addProperty("skippedBlocks", skipped);
        result.addProperty("snapshotRevision", revision);
        result.add("error", null);
        return result;
    }

    static Instant deadline(JsonObject request) throws BuildException {
        Instant deadline;
        try {
            deadline = Instant.parse(string(request, "deadline"));
        } catch (RuntimeException exception) {
            throw new BuildException("DENIED", "Build deadline is invalid");
        }
        if (!Instant.now().isBefore(deadline)) throw new BuildException("TIMEOUT", "Build deadline has expired");
        return deadline;
    }

    static String uuid(JsonObject object, String key) throws BuildException {
        String value = string(object, key);
        try {
            if (!UUID.fromString(value).toString().equals(value)) {
                throw new IllegalArgumentException();
            }
            return value.toLowerCase(java.util.Locale.ROOT);
        } catch (IllegalArgumentException exception) {
            throw new BuildException("DENIED", "Build identifier is invalid");
        }
    }

    static String string(JsonObject object, String key) throws BuildException {
        if (!object.has(key) || !object.get(key).isJsonPrimitive() || !object.getAsJsonPrimitive(key).isString()) {
            throw new BuildException("DENIED", "Build request field is invalid");
        }
        return object.get(key).getAsString();
    }

    static int integer(JsonObject object, String key) throws BuildException {
        try {
            if (!object.has(key) || !object.get(key).isJsonPrimitive() || !object.getAsJsonPrimitive(key).isNumber()) {
                throw new NumberFormatException();
            }
            int value = object.get(key).getAsInt();
            if (object.get(key).getAsDouble() != value) throw new NumberFormatException();
            return value;
        } catch (NumberFormatException exception) {
            throw new BuildException("DENIED", "Build integer field is invalid");
        }
    }

    static JsonArray array(JsonObject object, String key) throws BuildException {
        if (!object.has(key) || !object.get(key).isJsonArray()) {
            throw new BuildException("DENIED", "Build array field is invalid");
        }
        return object.getAsJsonArray(key);
    }

    static int[] vector(JsonArray values) throws BuildException {
        if (values.size() != 3) throw new BuildException("DENIED", "Build position must contain three integers");
        int[] result = new int[3];
        for (int index = 0; index < result.length; index += 1) {
            JsonElement value = values.get(index);
            if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) {
                throw new BuildException("DENIED", "Build position contains an invalid coordinate");
            }
            try {
                result[index] = value.getAsInt();
                if (value.getAsDouble() != result[index]) throw new NumberFormatException();
            } catch (NumberFormatException exception) {
                throw new BuildException("DENIED", "Build position contains an invalid coordinate");
            }
        }
        return result;
    }

    private static int coordinate(long value) throws BuildException {
        if (value < Integer.MIN_VALUE || value > Integer.MAX_VALUE) {
            throw new BuildException("BOUNDS", "Build coordinate overflows the world coordinate range");
        }
        return (int) value;
    }

    static void requireKeys(JsonObject object, String... required) throws BuildException {
        Set<String> expected = Set.of(required);
        if (!object.keySet().equals(expected)) throw new BuildException("DENIED", "Build request contains unknown or missing fields");
        // Block entries carry no version; only top-level requests declare one.
        if (!expected.contains("schemaVersion")) return;
        if (!object.has("schemaVersion") || !object.get("schemaVersion").isJsonPrimitive()
                || !object.getAsJsonPrimitive("schemaVersion").isNumber()
                || object.get("schemaVersion").getAsDouble() != (expected.contains("details") ? 3 : 2)) {
            throw new BuildException("DENIED", "Unsupported build schema version");
        }
    }

    private interface IoOperation {
        void run() throws IOException;
    }

    private record BuildPlan(String world, List<Target> targets, int rotation) {}
    private record BuildBatch(List<Target> targets) {}
    private record Target(int x, int y, int z, String state, String beforeState) {}

    final class BuildRun {
        private final String requestId;
        private final String jobId;
        private final String planHash;
        private final Instant deadline;
        private final String worldName;
        private final List<Target> targets;
        private List<LivingDetail> details;
        private final boolean undo;
        private final int rotation;
        private final int minX;
        private final int maxX;
        private final int minY;
        private final int maxY;
        private final int minZ;
        private final int maxZ;
        private final CompletableFuture<JsonObject> result = new CompletableFuture<>();
        private final Object mutationLock = new Object();
        private int cursor;
        private int applied;
        private int skipped;
        private String revision;
        private boolean preflight = true;
        private boolean pendingJournal;
        private final Map<String, String> normalizedStates = new HashMap<>();
        private final Map<String, BlockData> validated = new HashMap<>();
        private int normalizedTo;
        private volatile boolean cancelled;

        private BuildRun(String requestId, String jobId, String planHash, Instant deadline,
                         String worldName, List<Target> targets, boolean undo, int rotation) {
            this.requestId = requestId;
            this.jobId = jobId;
            this.planHash = planHash;
            this.deadline = deadline;
            this.worldName = worldName;
            this.targets = targets;
            this.undo = undo;
            this.rotation = rotation;
            this.minX = targets.stream().mapToInt(Target::x).min().orElse(0);
            this.maxX = targets.stream().mapToInt(Target::x).max().orElse(0);
            this.minY = targets.stream().mapToInt(Target::y).min().orElse(0);
            this.maxY = targets.stream().mapToInt(Target::y).max().orElse(0);
            this.minZ = targets.stream().mapToInt(Target::z).min().orElse(0);
            this.maxZ = targets.stream().mapToInt(Target::z).max().orElse(0);
        }

        private void schedule(long ticks) {
            Bukkit.getScheduler().runTaskLater(plugin, this::tick, ticks);
        }

        private void tick() {
            synchronized (mutationLock) { tickLocked(); }
        }

        private void tickLocked() {
            if (cancelled || result.isDone()) return;
            if (!Instant.now().isBefore(deadline)) {
                fail(new BuildException("TIMEOUT", "Build deadline expired"));
                return;
            }
            if (paused) {
                schedule(20L);
                return;
            }
            if (Bukkit.getTPS()[0] < config.minimumTps()) {
                schedule(20L);
                return;
            }
            World world = Bukkit.getWorld(worldName);
            if (world == null) {
                fail(new BuildException("UNLOADED", "Build world is unavailable"));
                return;
            }
            if (details != null) {
                applyDetail(world);
                return;
            }
            long start = System.nanoTime();
            int end = Math.min(cursor + sliceSize(config.maxBuildBlocksPerTick(), nanosPerBlock,
                    Bukkit.getAverageTickTime()), targets.size());
            if (preflight && !undo && normalizedTo < end) {
                try {
                    StructureRotation blockRotation = switch (rotation) {
                        case 0 -> StructureRotation.NONE;
                        case 90 -> StructureRotation.CLOCKWISE_90;
                        case 180 -> StructureRotation.CLOCKWISE_180;
                        case 270 -> StructureRotation.COUNTERCLOCKWISE_90;
                        default -> throw new IllegalArgumentException("Invalid build rotation");
                    };
                    while (normalizedTo < end) {
                        Target target = targets.get(normalizedTo);
                        String state = normalizedStates.computeIfAbsent(target.state(), raw -> {
                            BlockData data = Bukkit.createBlockData(raw);
                            data.rotate(blockRotation);
                            return data.getAsString();
                        });
                        targets.set(normalizedTo++, new Target(target.x(), target.y(), target.z(), state, target.beforeState()));
                    }
                } catch (IllegalArgumentException exception) {
                    fail(new BuildException("DENIED", "Build block state or rotation is invalid"));
                    return;
                }
            }
            if (preflight) {
                try {
                    validateBatch(this, targets.subList(cursor, end), world);
                    measureSlice(start, end - cursor);
                    cursor = end;
                    if (cursor >= targets.size()) {
                        cursor = 0;
                        preflight = false;
                    }
                    schedule(1L);
                } catch (BuildException exception) {
                    if ("TPS".equals(exception.code)) schedule(20L);
                    else fail(exception);
                } catch (RuntimeException exception) {
                    fail(new BuildException("INTERNAL", "Build preflight failed"));
                }
                return;
            }
            if (pendingJournal) return;
            List<Target> batch = targets.subList(cursor, end);
            try {
                validateBatch(this, batch, world);
                List<Target> changed = changedTargets(batch, world);
                if (changed.isEmpty()) {
                    measureSlice(start, batch.size());
                    cursor = end;
                    scheduleOrFinish();
                    return;
                }
                if (!undo) {
                    pendingJournal = true;
                    JsonArray before = journalBatch(changed, world);
                    measureSlice(start, batch.size());
                    journalIo.execute(() -> {
                        try {
                            journal.appendBatch(jobId, planHash, before);
                            Bukkit.getScheduler().runTask(plugin, () -> applyBatch(world, batch, changed, end));
                        } catch (IOException exception) {
                            Bukkit.getScheduler().runTask(plugin,
                                    () -> fail(new BuildException("JOURNAL", "Undo journal could not be persisted")));
                        }
                    });
                } else {
                    applyBatch(world, batch, changed, end);
                }
            } catch (BuildException exception) {
                if ("TPS".equals(exception.code)) schedule(20L);
                else fail(exception);
            } catch (RuntimeException exception) {
                fail(new BuildException("INTERNAL", "Build batch validation failed"));
            }
        }

        private void applyDetail(World world) {
            try {
                ClaimProtectionService.Snapshot snapshot = claims.snapshot();
                if (snapshot.revision() == null || snapshot.revision().isBlank() || snapshot.revision().length() > 128 ||
                        revision != null && !revision.equals(snapshot.revision())) {
                    throw new BuildException("CLAIMS_UNKNOWN", "Claim revision changed during site finishing");
                }
                revision = snapshot.revision();
                if (details.get(cursor).apply(world, config, snapshot, ownership)) applied++;
                else skipped++;
                if (++cursor < details.size()) schedule(1L);
                else {
                    result.complete(completed(requestId, jobId, applied, skipped, revision));
                    active.compareAndSet(this, null);
                }
            } catch (BuildException exception) {
                fail(exception);
            } catch (RuntimeException exception) {
                fail(new BuildException("INTERNAL", "Site finishing failed", "unknown"));
            }
        }

        private List<Target> changedTargets(List<Target> batch, World world) {
            List<Target> changed = new ArrayList<>();
            for (Target target : batch) {
                String current = world.getBlockAt(target.x(), target.y(), target.z()).getBlockData().getAsString();
                if (undo) {
                    if (BuildRules.undoDecision(current, target.state(), target.beforeState())
                            == BuildRules.UndoDecision.SKIP) skipped += 1;
                    else changed.add(target);
                } else if (current.equals(target.state())) skipped += 1;
                else changed.add(new Target(target.x(), target.y(), target.z(), target.state(), current));
            }
            return changed;
        }

        private JsonArray journalBatch(List<Target> changed, World world) {
            JsonArray blocks = new JsonArray();
            for (Target target : changed) {
                JsonObject block = new JsonObject();
                block.addProperty("x", target.x());
                block.addProperty("y", target.y());
                block.addProperty("z", target.z());
                block.addProperty("before", target.beforeState());
                block.addProperty("after", target.state());
                blocks.add(block);
            }
            return blocks;
        }

        private void applyBatch(World world, List<Target> batch, List<Target> changed, int end) {
            synchronized (mutationLock) { applyBatchLocked(world, batch, changed, end); }
        }

        private void applyBatchLocked(World world, List<Target> batch, List<Target> changed, int end) {
            if (cancelled || result.isDone()) return;
            if (!Instant.now().isBefore(deadline)) {
                fail(new BuildException("TIMEOUT", "Build deadline expired"));
                return;
            }
            if (paused || Bukkit.getTPS()[0] < config.minimumTps()) {
                Bukkit.getScheduler().runTaskLater(plugin, () -> applyBatch(world, batch, changed, end), 20L);
                return;
            }
            long start = System.nanoTime();
            try {
                Player bot = validateBatch(this, batch, world);
                ClaimProtectionService.Snapshot live = claims.snapshot();
                if (!live.revision().equals(snapshotRevision())) {
                    throw new BuildException("CLAIMS_UNKNOWN", "Claim revision changed before placement");
                }
                for (Target target : changed) {
                    String current = world.getBlockAt(target.x(), target.y(), target.z()).getBlockData().getAsString();
                    boolean expected = undo
                            ? BuildRules.undoDecision(current, target.state(), target.beforeState())
                                    == BuildRules.UndoDecision.RESTORE
                            : current.equals(target.beforeState());
                    if (!expected) {
                        throw new BuildException("CONFLICT", "A target changed while the undo journal was being persisted");
                    }
                }
                for (Target target : changed) {
                    BlockData data = validated.get(target.state());
                    if (data == null) data = Bukkit.createBlockData(target.state());
                    try {
                        Block block = world.getBlockAt(target.x(), target.y(), target.z());
                        if (!undo && !data.getMaterial().isAir() && (!block.canPlace(data)
                                || config.worldBorderMode() && !LiveProtection.attached(world,
                                        target.x(), target.y(), target.z()))) {
                            throw new BuildException("DENIED", "Unsupported placement");
                        }
                        block.setBlockData(data, false);
                        if (undo || data.getMaterial().isAir()) {
                            ownership.remove(world.getName(), target.x(), target.y(), target.z());
                        } else {
                            ownership.record(world.getName(), target.x(), target.y(), target.z());
                        }
                        if (!undo && data.getMaterial().isItem()) PointAction.debit(bot, data.getMaterial());
                    } catch (RuntimeException exception) {
                        ownership.requestSave(journalIo);
                        fail(new BuildException("INTERNAL", "A block update may have partially applied", "unknown"));
                        return;
                    }
                    applied += 1;
                    if (!undo) placedBlocks++;
                }
                ownership.requestSave(journalIo);
                measureSlice(start, batch.size());
                cursor = end;
                pendingJournal = false;
                scheduleOrFinish();
            } catch (BuildException | RuntimeException exception) {
                fail(exception instanceof BuildException buildException ? buildException
                        : new BuildException("DENIED", "Build block state is invalid"));
            }
        }

        private void scheduleOrFinish() {
            if (cursor < targets.size()) {
                schedule(1L);
                return;
            }
            String finalRevision = revision == null ? "claims-v2-unknown" : revision;
            journalIo.execute(() -> {
                try {
                    if (undo) journal.markUndone(jobId, planHash);
                    else journal.completeJob(jobId, planHash, applied, skipped, finalRevision);
                    try {
                        journal.audit(undo ? "undo" : "apply", jobId, planHash, applied, finalRevision);
                    } catch (IOException exception) {
                        plugin.getLogger().warning("Build completed, but its audit record could not be rotated.");
                    }
                    Bukkit.getScheduler().runTask(plugin, () -> {
                        if (undo) paused = true;
                        result.complete(completed(requestId, jobId, applied, skipped, finalRevision));
                        active.compareAndSet(this, null);
                    });
                } catch (IOException exception) {
                    Bukkit.getScheduler().runTask(plugin,
                            () -> fail(new BuildException("JOURNAL", "Build completion could not be persisted")));
                }
            });
        }

        private boolean intersects(BoundingBox box) {
            return box.getMaxX() > minX && box.getMinX() < (double) maxX + 1
                    && box.getMaxY() > minY && box.getMinY() < (double) maxY + 1
                    && box.getMaxZ() > minZ && box.getMinZ() < (double) maxZ + 1;
        }

        private void cancel(String reason) {
            synchronized (mutationLock) {
                cancelled = true;
                fail(new BuildException("PAUSED", reason));
            }
        }

        private void fail(BuildException exception) {
            synchronized (mutationLock) {
                String worldState = exception.worldState();
                if ("unchanged".equals(worldState) && applied > 0) worldState = "partial";
                BuildException progress = exception.withProgress(applied, skipped, revision, worldState);
                if (result.completeExceptionally(progress)) active.compareAndSet(this, null);
            }
        }

        private CompletableFuture<JsonObject> result() { return result; }
        private Instant deadline() { return deadline; }
        private String jobId() { return jobId; }
        private boolean undo() { return undo; }
        private String snapshotRevision() { return revision; }
        private void snapshotRevision(String value) { revision = value; }
    }

    static final class BuildException extends Exception {
        private final String code;
        private final int appliedBlocks;
        private final int skippedBlocks;
        private final String snapshotRevision;
        private final String worldState;

        BuildException(String code, String message) {
            this(code, message, 0, 0, null, "unchanged");
        }

        BuildException(String code, String message, String worldState) {
            this(code, message, 0, 0, null, worldState);
        }

        private BuildException(String code, String message, int appliedBlocks, int skippedBlocks,
                               String snapshotRevision, String worldState) {
            super(message);
            this.code = code;
            this.appliedBlocks = appliedBlocks;
            this.skippedBlocks = skippedBlocks;
            this.snapshotRevision = snapshotRevision;
            this.worldState = worldState;
        }

        String code() {
            return code;
        }

        int appliedBlocks() { return appliedBlocks; }
        int skippedBlocks() { return skippedBlocks; }
        String snapshotRevision() { return snapshotRevision; }
        String worldState() { return worldState; }

        BuildException withProgress(int applied, int skipped, String revision, String outcome) {
            return new BuildException(code, getMessage(), applied, skipped, revision, outcome);
        }
    }
}
