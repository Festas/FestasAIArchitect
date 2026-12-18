package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.scheduler.BukkitRunnable;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

final class SnapshotService {
    private final FestasAIBridge plugin;
    private final BridgeConfig config;
    private final ClaimProtectionService claimProtection;

    SnapshotService(FestasAIBridge plugin, BridgeConfig config, ClaimProtectionService claimProtection) {
        this.plugin = plugin;
        this.config = config;
        this.claimProtection = claimProtection;
    }

    JsonObject handle(JsonObject request, BuildService builds) throws Exception {
        String operation = requiredString(request, "operation");
        if (operation.equals("say") || operation.equals("whisper")) return chat(operation, request);
        switch (operation) {
            case "assist" -> requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "bounds", "material");
            case "inscribe" -> requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "bounds", "material", "lines");
            default -> requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "bounds");
        }
        if (!request.has("schemaVersion") || !request.get("schemaVersion").isJsonPrimitive()
                || !request.getAsJsonPrimitive("schemaVersion").isNumber()
                || request.get("schemaVersion").getAsDouble() != 1) {
            throw new SnapshotException("INTERNAL", "Unsupported request schema");
        }
        requiredString(request, "requestId");
        JsonObject bounds = request.getAsJsonObject("bounds");
        requireKeys(bounds, "world", "min", "max");
        String worldName = requiredString(bounds, "world");
        int[] min = vector(bounds.getAsJsonArray("min"));
        int[] max = vector(bounds.getAsJsonArray("max"));
        if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) {
            throw new SnapshotException("BOUNDS", "Bounds minimum must not exceed maximum");
        }
        if (!config.contains(worldName, min[0], min[1], min[2])
                || !config.contains(worldName, max[0], max[1], max[2])) {
            throw new SnapshotException("BOUNDS", "Requested bounds are outside the configured settlement zone");
        }

        long sizeX = (long) max[0] - min[0] + 1;
        long sizeY = (long) max[1] - min[1] + 1;
        long sizeZ = (long) max[2] - min[2] + 1;
        long blocks;
        long terrainColumns;
        try {
            blocks = Math.multiplyExact(Math.multiplyExact(sizeX, sizeY), sizeZ);
            terrainColumns = Math.multiplyExact(sizeX, sizeZ);
        } catch (ArithmeticException exception) {
            throw new SnapshotException("LIMIT", "Requested snapshot exceeds configured size limits");
        }
        int chunkMinX = Math.floorDiv(min[0], 16);
        int chunkMaxX = Math.floorDiv(max[0], 16);
        int chunkMinZ = Math.floorDiv(min[2], 16);
        int chunkMaxZ = Math.floorDiv(max[2], 16);
        long chunks = (long) (chunkMaxX - chunkMinX + 1) * (chunkMaxZ - chunkMinZ + 1);
        if (blocks < 1 || blocks > config.maxBlocksPerRequest()
                || chunks > config.maxChunksPerRequest() || terrainColumns > 65_536) {
            throw new SnapshotException("LIMIT", "Requested snapshot exceeds configured size limits");
        }
        boolean point = List.of("action_claim", "frontier", "assist", "inscribe", "relocate").contains(operation);
        if (point && blocks != 1) throw new SnapshotException("LIMIT", "An action claim requires one position");
        if (!point && !operation.equals("terrain") && !operation.equals("volume") && !operation.equals("claims")) {
            throw new SnapshotException("INTERNAL", "Unsupported bridge operation");
        }
        Instant deadline = Instant.parse(requiredString(request, "deadline"));
        if (!Instant.now().isBefore(deadline)) throw new SnapshotException("TIMEOUT", "Request deadline has expired");
        if (point) {
            PointAction action = PointAction.parse(operation, request, config);
            long until = Math.min(deadline.toEpochMilli(), System.currentTimeMillis() + config.requestTimeoutMs());
            var future = Bukkit.getScheduler().callSyncMethod(plugin,
                    () -> action.execute(config, builds, claimProtection, worldName, min[0], min[1], min[2], until));
            PointAction.Result result;
            try {
                result = future.get(Math.max(1, until - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
            } catch (java.util.concurrent.ExecutionException exception) {
                if (exception.getCause() instanceof SnapshotException denied) throw denied;
                throw new SnapshotException("INTERNAL", "Point operation failed");
            } catch (java.util.concurrent.TimeoutException exception) {
                throw new SnapshotException("TIMEOUT", "Point operation timed out");
            } finally {
                future.cancel(false);
            }
            JsonObject output = baseSnapshot(worldName, min, max, UUID.randomUUID().toString(), result.revision());
            JsonObject column = new JsonObject();
            column.addProperty("x", min[0]);
            column.addProperty("z", min[2]);
            column.addProperty("surfaceY", min[1]);
            column.addProperty("biome", result.biome());
            column.addProperty("waterY", result.water() ? min[1] : null);
            column.addProperty("slope", 0);
            column.addProperty("claim", result.status().name().toLowerCase(java.util.Locale.ROOT));
            JsonArray columns = new JsonArray();
            columns.add(column);
            output.add("columns", columns);
            return output;
        }

        CaptureData captured = captureChunks(worldName, min, max, chunkMinX, chunkMaxX, chunkMinZ, chunkMaxZ, deadline);
        String snapshotId = UUID.randomUUID().toString();
        JsonObject snapshot = operation.equals("volume")
                ? volumeSnapshot(worldName, min, max, captured, snapshotId, deadline)
                : terrainSnapshot(worldName, min, max, captured, snapshotId, deadline);
        return snapshot;
    }

    private CaptureData captureChunks(
            String worldName,
            int[] min,
            int[] max,
            int minChunkX,
            int maxChunkX,
            int minChunkZ,
            int maxChunkZ,
            Instant deadline
    ) throws Exception {
        List<int[]> coordinates = new ArrayList<>();
        for (int x = minChunkX; x <= maxChunkX; x += 1) {
            for (int z = minChunkZ; z <= maxChunkZ; z += 1) coordinates.add(new int[]{x, z});
        }
        long boundedDeadline = Math.min(deadline.toEpochMilli(), System.currentTimeMillis() + config.requestTimeoutMs());
        CompletableFuture<CaptureData> result = new CompletableFuture<>();
        new BukkitRunnable() {
            private final Map<Long, ChunkSnapshot> captured = new HashMap<>();
            private World world;
            private ClaimProtectionService.Snapshot claimSnapshot;
            private int cursor;

            @Override
            public void run() {
                if (world == null) world = Bukkit.getWorld(worldName);
                if (world == null) {
                    cancel();
                    result.completeExceptionally(new SnapshotException("UNLOADED", "Requested world is unavailable"));
                    return;
                }
                if (!(Bukkit.getTPS()[0] >= config.minimumTps())) {
                    cancel();
                    result.completeExceptionally(new SnapshotException("LIMIT", "Snapshot deferred because server TPS is below the configured threshold"));
                    return;
                }
                if (System.currentTimeMillis() >= boundedDeadline) {
                    cancel();
                    result.completeExceptionally(new SnapshotException("TIMEOUT", "Snapshot capture deadline expired"));
                    return;
                }
                int end = Math.min(cursor + config.maxChunksPerTick(), coordinates.size());
                try {
                    if (min[1] < world.getMinHeight() || max[1] >= world.getMaxHeight()
                            || !LiveProtection.bounds(world, config).permits(min[0], max[0], min[2], max[2])) {
                        throw new SnapshotException("BOUNDS", "Outside live world bounds");
                    }
                    if (claimSnapshot == null) {
                        claimSnapshot = claimProtection.snapshot();
                        if (claimSnapshot.revision() == null || claimSnapshot.revision().isBlank()
                                || claimSnapshot.revision().length() > 128) {
                            throw new SnapshotException("CLAIMS_UNKNOWN", "Claim revision is unavailable");
                        }
                    }
                    while (cursor < end) {
                        int[] coordinate = coordinates.get(cursor++);
                        if (!world.isChunkLoaded(coordinate[0], coordinate[1])) {
                            throw new SnapshotException("UNLOADED", "A requested chunk is not loaded");
                        }
                        Chunk chunk = world.getChunkAt(coordinate[0], coordinate[1]);
                        captured.put(chunkKey(coordinate[0], coordinate[1]), chunk.getChunkSnapshot(false, true, false, false));
                    }
                    if (cursor == coordinates.size()) {
                        String finalRevision = claimProtection.revision();
                        if (!claimSnapshot.revision().equals(finalRevision)) {
                            throw new SnapshotException("CLAIMS_UNKNOWN", "Claim revision changed during snapshot capture");
                        } else {
                            cancel();
                            result.complete(new CaptureData(captured, claimSnapshot));
                        }
                    }
                } catch (Exception exception) {
                    cancel();
                    result.completeExceptionally(exception);
                }
            }
        }.runTaskTimer(plugin, 0L, 1L);
        long waitMs = Math.max(1L, boundedDeadline - System.currentTimeMillis());
        try {
            return result.get(waitMs, TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.TimeoutException exception) {
            throw new SnapshotException("TIMEOUT", "Snapshot capture timed out");
        } catch (java.util.concurrent.ExecutionException exception) {
            if (exception.getCause() instanceof SnapshotException snapshotException) throw snapshotException;
            throw new SnapshotException("INTERNAL", "Snapshot capture failed");
        }
    }

    private JsonObject terrainSnapshot(
            String worldName, int[] min, int[] max, CaptureData captured, String snapshotId, Instant deadline
    ) throws Exception {
        JsonArray columns = new JsonArray();
        Map<String, Integer> surfaceHeights = new HashMap<>();
        Map<String, JsonObject> outputColumns = new LinkedHashMap<>();
        for (int x = min[0]; x <= max[0]; x += 1) {
            for (int z = min[2]; z <= max[2]; z += 1) {
                ChunkSnapshot chunk = captured.snapshots().get(chunkKey(Math.floorDiv(x, 16), Math.floorDiv(z, 16)));
                int localX = Math.floorMod(x, 16);
                int localZ = Math.floorMod(z, 16);
                int surfaceY = Integer.MIN_VALUE;
                int waterY = Integer.MIN_VALUE;
                for (int y = max[1]; y >= min[1]; y -= 1) {
                    Material material = chunk.getBlockType(localX, y, localZ);
                    if (waterY == Integer.MIN_VALUE && (material == Material.WATER || material == Material.BUBBLE_COLUMN)) {
                        waterY = y;
                    }
                    if (material.isSolid()) {
                        surfaceY = y;
                        break;
                    }
                }
                if (surfaceY == Integer.MIN_VALUE) {
                    throw new SnapshotException("UNLOADED", "Surface could not be determined within the requested bounds");
                }
                surfaceHeights.put(columnKey(x, z), surfaceY);
                JsonObject column = new JsonObject();
                column.addProperty("x", x);
                column.addProperty("z", z);
                column.addProperty("surfaceY", surfaceY);
                column.addProperty("biome", chunk.getBiome(localX, surfaceY, localZ).getKey().toString());
                if (waterY == Integer.MIN_VALUE) column.add("waterY", null);
                else column.addProperty("waterY", waterY);
                column.addProperty("slope", 0);
                outputColumns.put(columnKey(x, z), column);
            }
        }
        for (int x = min[0]; x <= max[0]; x += 1) {
            for (int z = min[2]; z <= max[2]; z += 1) {
                JsonObject column = outputColumns.get(columnKey(x, z));
                column.addProperty("slope", slope(surfaceHeights, x, z));
                columns.add(column);
            }
        }
        Map<String, ClaimProtectionAdapter.Status> claims = captureClaims(
                worldName, columns, captured.claimSnapshot(), deadline
        );
        for (int index = 0; index < columns.size(); index += 1) {
            JsonObject column = columns.get(index).getAsJsonObject();
            column.addProperty("claim", claims.getOrDefault(
                    columnKey(column.get("x").getAsInt(), column.get("z").getAsInt()),
                    ClaimProtectionAdapter.Status.UNKNOWN
            ).name().toLowerCase(java.util.Locale.ROOT));
        }
        JsonObject output = baseSnapshot(worldName, min, max, snapshotId, captured.claimSnapshot().revision());
        output.add("columns", columns);
        return output;
    }

    // A volume is not a height map. There may be no solid block at all after a removal or above a roof.
    static int volumeProbeY(int surfaceY, int minY) {
        return surfaceY == Integer.MIN_VALUE ? minY : surfaceY;
    }

    private JsonObject volumeSnapshot(
            String worldName, int[] min, int[] max, CaptureData captured, String snapshotId, Instant deadline
    ) throws Exception {
        JsonArray claimColumns = new JsonArray();
        for (int x = min[0]; x <= max[0]; x += 1) {
            for (int z = min[2]; z <= max[2]; z += 1) {
                ChunkSnapshot chunk = captured.snapshots().get(chunkKey(Math.floorDiv(x, 16), Math.floorDiv(z, 16)));
                int surfaceY = Integer.MIN_VALUE;
                for (int y = max[1]; y >= min[1]; y -= 1) {
                    if (chunk.getBlockType(Math.floorMod(x, 16), y, Math.floorMod(z, 16)).isSolid()) {
                        surfaceY = y;
                        break;
                    }
                }
                JsonObject column = new JsonObject();
                column.addProperty("x", x);
                column.addProperty("z", z);
                column.addProperty("surfaceY", volumeProbeY(surfaceY, min[1]));
                claimColumns.add(column);
            }
        }
        Map<String, ClaimProtectionAdapter.Status> claims = captureClaims(
                worldName, claimColumns, captured.claimSnapshot(), deadline
        );
        if (claims.values().stream().anyMatch(status -> status == ClaimProtectionAdapter.Status.UNKNOWN)) {
            throw new SnapshotException("CLAIMS_UNKNOWN", "Claim protection status is unavailable");
        }
        JsonObject output = baseSnapshot(worldName, min, max, snapshotId, captured.claimSnapshot().revision());
        JsonArray palette = new JsonArray();
        JsonArray indices = new JsonArray();
        Map<Material, Integer> paletteIndex = new HashMap<>();
        for (int x = min[0]; x <= max[0]; x += 1) {
            for (int z = min[2]; z <= max[2]; z += 1) {
                ChunkSnapshot chunk = captured.snapshots().get(chunkKey(Math.floorDiv(x, 16), Math.floorDiv(z, 16)));
                for (int y = min[1]; y <= max[1]; y += 1) {
                    Material material = chunk.getBlockType(Math.floorMod(x, 16), y, Math.floorMod(z, 16));
                    int index = paletteIndex.computeIfAbsent(material, key -> {
                        palette.add(key.getKey().toString());
                        return palette.size() - 1;
                    });
                    indices.add(index);
                }
            }
        }
        output.add("palette", palette);
        output.add("indices", indices);
        return output;
    }

    private Map<String, ClaimProtectionAdapter.Status> captureClaims(
            String worldName, JsonArray columns, ClaimProtectionService.Snapshot claimSnapshot, Instant requestDeadline
    ) throws Exception {
        int verificationLimit = config.maxChunksPerTick() * 256;
        requireClaimVerificationLimit(columns.size(), verificationLimit);
        Instant deadline = Instant.ofEpochMilli(
                Math.min(requestDeadline.toEpochMilli(), System.currentTimeMillis() + config.requestTimeoutMs())
        );
        CompletableFuture<Map<String, ClaimProtectionAdapter.Status>> result = new CompletableFuture<>();
        new BukkitRunnable() {
            private final Map<String, ClaimProtectionAdapter.Status> statuses = new HashMap<>();
            private World world;
            private int cursor;
            private boolean verifying;

            @Override
            public void run() {
                if (world == null) world = Bukkit.getWorld(worldName);
                if (world == null) {
                    cancel();
                    result.completeExceptionally(new SnapshotException("UNLOADED", "Requested world is unavailable"));
                    return;
                }
                if (!Instant.now().isBefore(deadline)) {
                    cancel();
                    result.completeExceptionally(new SnapshotException("TIMEOUT", "Claim snapshot deadline expired"));
                    return;
                }
                if (!(Bukkit.getTPS()[0] >= config.minimumTps())) {
                    cancel();
                    result.completeExceptionally(new SnapshotException("LIMIT", "Claim snapshot deferred because server TPS is below the configured threshold"));
                    return;
                }
                int perTick = config.maxChunksPerTick() * 256;
                int end = Math.min(cursor + perTick, columns.size());
                try {
                    LiveProtection.Bounds bounds = LiveProtection.bounds(world, config);
                    while (cursor < end) {
                        JsonObject column = columns.get(cursor++).getAsJsonObject();
                        int x = column.get("x").getAsInt();
                        int z = column.get("z").getAsInt();
                        int y = column.get("surfaceY").getAsInt();
                        if (!bounds.permits(x, x, z, z)) throw new SnapshotException("BOUNDS", "Outside live world bounds");
                        ClaimProtectionAdapter.Status status = safeClaim(claimSnapshot, world, x, y, z);
                        String key = columnKey(x, z);
                        if (verifying) {
                            requireSameClaimStatus(
                                    statuses.get(key),
                                    status == null ? ClaimProtectionAdapter.Status.UNKNOWN : status
                            );
                        } else {
                            statuses.put(key, status == null ? ClaimProtectionAdapter.Status.UNKNOWN : status);
                        }
                    }
                    if (cursor == columns.size()) {
                        if (!verifying) {
                            verifying = true;
                            cursor = 0;
                            return;
                        }
                        String finalRevision = claimProtection.revision();
                        if (!claimSnapshot.revision().equals(finalRevision)) {
                            throw new SnapshotException("CLAIMS_UNKNOWN", "Claim revision changed during snapshot capture");
                        }
                        cancel();
                        result.complete(statuses);
                    }
                } catch (RuntimeException exception) {
                    cancel();
                    result.completeExceptionally(exception instanceof SnapshotException
                            ? exception
                            : new SnapshotException("CLAIMS_UNKNOWN", "Claim protection check failed"));
                }
            }
        }.runTaskTimer(plugin, 0L, 1L);
        long waitMs = Math.max(1L, Math.min(config.requestTimeoutMs(), deadline.toEpochMilli() - System.currentTimeMillis()));
        try {
            return result.get(waitMs, TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.TimeoutException exception) {
            throw new SnapshotException("TIMEOUT", "Claim snapshot timed out");
        } catch (java.util.concurrent.ExecutionException exception) {
            if (exception.getCause() instanceof SnapshotException snapshotException) throw snapshotException;
            throw new SnapshotException("CLAIMS_UNKNOWN", "Claim snapshot failed");
        }
    }

    static void requireSameClaimStatus(
            ClaimProtectionAdapter.Status captured, ClaimProtectionAdapter.Status confirmed
    ) {
        if (captured != confirmed) {
            throw new SnapshotException("CLAIMS_UNKNOWN", "Claim status changed during snapshot capture");
        }
    }

    static void requireClaimVerificationLimit(int columns, int limit) {
        if (columns > limit) {
            throw new SnapshotException("LIMIT", "Claim verification exceeds the per-tick safety bound");
        }
    }

    private ClaimProtectionAdapter.Status safeClaim(
            ClaimProtectionService.Snapshot claimSnapshot, World world, int x, int y, int z
    ) {
        try {
            return LiveProtection.check(claimSnapshot, world, x, y, z);
        } catch (RuntimeException exception) {
            return ClaimProtectionAdapter.Status.UNKNOWN;
        }
    }

    private static double slope(Map<String, Integer> heights, int x, int z) {
        int current = heights.get(columnKey(x, z));
        int maximum = 0;
        for (String adjacent : List.of(columnKey(x - 1, z), columnKey(x + 1, z), columnKey(x, z - 1), columnKey(x, z + 1))) {
            Integer neighbor = heights.get(adjacent);
            if (neighbor != null) maximum = Math.max(maximum, Math.abs(current - neighbor));
        }
        return maximum;
    }

    private static final java.util.regex.Pattern CHAT_TEXT =
            java.util.regex.Pattern.compile("[\\p{L}\\p{N} .,:;!?()'\u2019\"\u201e\u201c\u2013-]{1,240}");
    private static final java.util.regex.Pattern PLAYER_NAME = java.util.regex.Pattern.compile("[A-Za-z0-9_]{3,16}");
    private long nextChatAt;

    static boolean safeChat(String text) {
        return text != null && !text.isBlank() && !text.startsWith("/") && CHAT_TEXT.matcher(text).matches();
    }

    /**
     * Speaks as the bot through Paper's server-side chat, which needs no client chat signature.
     * Plain sentences only: never commands, colour codes or links; at most one message every 1.5 seconds.
     */
    private JsonObject chat(String operation, JsonObject request) throws Exception {
        if (operation.equals("say")) requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "message");
        else requireKeys(request, "schemaVersion", "requestId", "deadline", "operation", "message", "to");
        String message = requiredString(request, "message");
        String to = operation.equals("whisper") ? requiredString(request, "to") : null;
        if (!safeChat(message) || (to != null && !PLAYER_NAME.matcher(to).matches())) {
            throw new SnapshotException("BOUNDS", "Invalid chat message");
        }
        Instant deadline = Instant.parse(requiredString(request, "deadline"));
        long until = Math.min(deadline.toEpochMilli(), System.currentTimeMillis() + config.requestTimeoutMs());
        var future = Bukkit.getScheduler().callSyncMethod(plugin, () -> {
            long now = System.currentTimeMillis();
            if (now < nextChatAt) throw new SnapshotException("LIMIT", "Chat rate limit");
            World world = Bukkit.getWorld(config.world());
            org.bukkit.entity.Player bot = world == null ? null : LiveProtection.bot(world, config);
            if (bot == null) throw new SnapshotException("CLAIMS_UNKNOWN", "Physical actions unavailable");
            if (to == null) {
                bot.chat(message);
            } else {
                org.bukkit.entity.Player target = Bukkit.getPlayerExact(to);
                if (target == null) throw new SnapshotException("BOUNDS", "Chat target offline");
                target.sendMessage(net.kyori.adventure.text.Component.text(bot.getName() + " flüstert dir zu: " + message,
                        net.kyori.adventure.text.format.NamedTextColor.GRAY));
            }
            nextChatAt = now + 1_500;
            int[] at = {bot.getLocation().getBlockX(), bot.getLocation().getBlockY(), bot.getLocation().getBlockZ()};
            return at;
        });
        int[] at;
        try {
            at = future.get(Math.max(1, until - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.ExecutionException exception) {
            if (exception.getCause() instanceof SnapshotException denied) throw denied;
            throw new SnapshotException("INTERNAL", "Chat failed");
        } catch (java.util.concurrent.TimeoutException exception) {
            throw new SnapshotException("TIMEOUT", "Chat timed out");
        } finally {
            future.cancel(false);
        }
        JsonObject output = baseSnapshot(config.world(), at, at, UUID.randomUUID().toString(), "chat");
        output.add("columns", new JsonArray());
        return output;
    }

    private static JsonObject baseSnapshot(String world, int[] min, int[] max, String id, String claimRevision) {
        JsonObject snapshot = new JsonObject();
        snapshot.addProperty("schemaVersion", 1);
        snapshot.addProperty("snapshotId", id);
        snapshot.addProperty("capturedAt", Instant.now().toString());
        JsonObject bounds = new JsonObject();
        bounds.addProperty("world", world);
        bounds.add("min", vector(min));
        bounds.add("max", vector(max));
        snapshot.add("bounds", bounds);
        snapshot.addProperty("claimRevision", claimRevision);
        return snapshot;
    }

    private static JsonArray vector(int[] values) {
        JsonArray vector = new JsonArray();
        for (int value : values) vector.add(value);
        return vector;
    }

    private static int[] vector(JsonArray values) {
        if (values == null || values.size() != 3) throw new SnapshotException("BOUNDS", "Bounds vector must contain three integers");
        int[] result = new int[3];
        for (int index = 0; index < 3; index += 1) {
            if (!values.get(index).isJsonPrimitive() || !values.get(index).getAsJsonPrimitive().isNumber()) {
                throw new SnapshotException("BOUNDS", "Bounds coordinates must be integers");
            }
            double coordinate = values.get(index).getAsDouble();
            if (!Double.isFinite(coordinate) || coordinate != Math.rint(coordinate)
                    || coordinate < Integer.MIN_VALUE || coordinate > Integer.MAX_VALUE) {
                throw new SnapshotException("BOUNDS", "Bounds coordinates must be integers");
            }
            result[index] = (int) coordinate;
        }
        return result;
    }

    static String requiredString(JsonObject value, String key) {
        if (value == null || !value.has(key) || !value.get(key).isJsonPrimitive()
                || !value.getAsJsonPrimitive(key).isString()) {
            throw new SnapshotException("BOUNDS", "Invalid request payload");
        }
        String result = value.get(key).getAsString();
        if (result.isBlank() || result.length() > 128) throw new SnapshotException("BOUNDS", "Invalid request payload");
        return result;
    }

    private static void requireKeys(JsonObject value, String... allowed) {
        if (value == null || value.keySet().size() != allowed.length) {
            throw new SnapshotException("INTERNAL", "Request contains missing or unknown fields");
        }
        for (String key : allowed) {
            if (!value.has(key)) throw new SnapshotException("INTERNAL", "Request contains missing or unknown fields");
        }
    }

    private static long chunkKey(int x, int z) {
        return ((long) x << 32) ^ (z & 0xffffffffL);
    }

    private static String columnKey(int x, int z) {
        return x + ":" + z;
    }

    private record CaptureData(Map<Long, ChunkSnapshot> snapshots, ClaimProtectionService.Snapshot claimSnapshot) {}

    static final class SnapshotException extends RuntimeException {
        private final String code;

        SnapshotException(String code, String message) {
            super(message);
            this.code = code;
        }

        String code() {
            return code;
        }
    }
}
