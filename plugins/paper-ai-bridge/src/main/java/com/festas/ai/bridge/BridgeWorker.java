package com.festas.ai.bridge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.bukkit.plugin.java.JavaPlugin;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

final class BridgeWorker {
    private static final String GROUP = "bridge";
    private static final String STREAM = "festas:ai:rpc:requests";
    private static final int MAX_REQUEST_BYTES = 1_048_576;
    private static final int MAX_BUILD_REQUEST_BYTES = 20 * 1_048_576;
    private final JavaPlugin plugin;
    private final BridgeConfig config;
    private final SnapshotService snapshots;
    private final BuildService builds;
    private final AtlasService atlas;
    private final WorldService worlds;
    private final RedisRespClient redis;
    private final ThreadPoolExecutor jobs;
    private final ArrayDeque<Long> requestTimes = new ArrayDeque<>();
    private int acknowledgedSinceTrim;
    private volatile boolean running;
    private Thread poller;

    BridgeWorker(JavaPlugin plugin, BridgeConfig config, SnapshotService snapshots, BuildService builds,
                 AtlasService atlas, WorldService worlds) {
        this.plugin = plugin;
        this.config = config;
        this.snapshots = snapshots;
        this.builds = builds;
        this.atlas = atlas;
        this.worlds = worlds;
        this.redis = new RedisRespClient(config);
        this.jobs = new ThreadPoolExecutor(
                config.maxConcurrentJobs(),
                config.maxConcurrentJobs(),
                0L,
                TimeUnit.MILLISECONDS,
                new SynchronousQueue<>(),
                runnable -> {
                    Thread thread = new Thread(runnable, "festas-paper-bridge-job");
                    thread.setDaemon(true);
                    return thread;
                },
                new ThreadPoolExecutor.AbortPolicy()
        );
    }

    void start() {
        running = true;
        poller = new Thread(this::poll, "festas-paper-bridge-redis");
        poller.setDaemon(true);
        poller.start();
    }

    void stop() {
        running = false;
        if (poller != null) poller.interrupt();
        jobs.shutdownNow();
    }

    private void poll() {
        while (running) {
            try {
                ensureConsumerGroup();
                List<Object> message = reclaimPending();
                if (message == null) message = readNext();
                if (message == null || message.size() < 2) continue;
                String entryId = string(message.get(0));
                String payload = extractPayload(message.get(1));
                if (payload == null) {
                    acknowledge(entryId);
                    continue;
                }
                int maxBytes = isBuildRequest(payload) ? MAX_BUILD_REQUEST_BYTES : MAX_REQUEST_BYTES;
                if (payload.getBytes(StandardCharsets.UTF_8).length > maxBytes) {
                    rejectWhenAvailable(entryId, payload, "Request payload exceeds the byte limit");
                    continue;
                }
                try {
                    jobs.execute(() -> process(entryId, payload));
                } catch (java.util.concurrent.RejectedExecutionException exception) {
                    rejectWhenAvailable(entryId, payload, "Snapshot job capacity is full");
                }
            } catch (IOException | RuntimeException exception) {
                if (!running) return;
                try {
                    Thread.sleep(1_000L);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }

    private void ensureConsumerGroup() throws IOException {
        try {
            redis.command("XGROUP", "CREATE", STREAM, GROUP, "0", "MKSTREAM");
        } catch (RedisRespClient.RedisCommandException exception) {
            if (!exception.getMessage().startsWith("BUSYGROUP")) throw exception;
        }
    }

    @SuppressWarnings("unchecked")
    private List<Object> reclaimPending() throws IOException {
        Object response = redis.command(
                "XAUTOCLAIM", STREAM, GROUP, config.consumer(), "30000", "0-0", "COUNT", "1"
        );
        if (!(response instanceof List<?> values) || values.size() < 2
                || !(values.get(1) instanceof List<?> entries) || entries.isEmpty()
                || !(entries.get(0) instanceof List<?> entry)) return null;
        List<Object> message = (List<Object>) entry;
        String payload = message.size() > 1 ? extractPayload(message.get(1)) : null;
        String requestId = payload == null ? null : requestIdFrom(payload);
        if (validRequestId(requestId)
                && redis.command("GET", "festas:ai:rpc:lock:" + requestId) != null) return null;
        return message;
    }

    @SuppressWarnings("unchecked")
    private List<Object> readNext() throws IOException {
        Object response = redis.command(
                "XREADGROUP", "GROUP", GROUP, config.consumer(), "COUNT", "1", "BLOCK", "1000",
                "STREAMS", STREAM, ">"
        );
        if (!(response instanceof List<?> streams) || streams.isEmpty()) return null;
        Object stream = streams.get(0);
        if (!(stream instanceof List<?> streamParts) || streamParts.size() < 2
                || !(streamParts.get(1) instanceof List<?> entries) || entries.isEmpty()
                || !(entries.get(0) instanceof List<?> entry)) return null;
        return (List<Object>) entry;
    }

    private void process(String entryId, String payload) {
        String requestId = requestIdFrom(payload);
        JsonObject request = null;
        boolean buildRequest = isBuildRequest(payload);
        boolean atlasRequest = isAtlasRequest(payload);
        boolean worldRequest = isWorldRequest(payload);
        try {
            if (!validRequestId(requestId)) {
                acknowledge(entryId);
                return;
            }
            String replyKey = "festas:ai:rpc:reply:" + requestId;
            if (redis.command("GET", replyKey) != null) {
                acknowledge(entryId);
                return;
            }
            String lockKey = "festas:ai:rpc:lock:" + requestId;
            String lockTtl = lockTtl(buildRequest, worldRequest);
            Object lock = redis.command("SET", lockKey, entryId, "NX", "PX", lockTtl);
            if (!"OK".equals(lock)) return;

            request = JsonParser.parseString(payload).getAsJsonObject();
            Instant deadline = Instant.parse(request.get("deadline").getAsString());
            if (!Instant.now().isBefore(deadline)) {
                throw new SnapshotService.SnapshotException("TIMEOUT", "Request deadline has expired");
            }
            if (!takeRateLimit()) {
                throw new SnapshotService.SnapshotException("LIMIT", "Bridge request rate limit exceeded");
            }

            if (atlasRequest) {
                String resultJson = atlas.handle(request).toString();
                if (resultJson.getBytes(StandardCharsets.UTF_8).length > 4_096) {
                    throw new AtlasException("LIMIT", "Atlas result exceeds the byte limit");
                }
                redis.command("SET", replyKey, resultJson, "EX", "60");
                releaseLock(lockKey);
                acknowledge(entryId);
                return;
            }

            if (worldRequest) {
                String resultJson = worlds.handle(request);
                if (resultJson.getBytes(StandardCharsets.UTF_8).length > WorldMath.MAX_REPLY_BYTES) {
                    throw new WorldMath.WorldException("LIMIT", "World result exceeds the byte limit");
                }
                redis.command("SET", replyKey, resultJson, "EX", "60");
                releaseLock(lockKey);
                acknowledge(entryId);
                return;
            }

            if (buildRequest) {
                JsonObject result = builds.handle(request);
                String resultJson = result.toString();
                if (resultJson.getBytes(StandardCharsets.UTF_8).length > 4_096) {
                    throw new BuildService.BuildException("LIMIT", "Build result exceeds the byte limit");
                }
                redis.command("SET", replyKey, resultJson, "EX", "600");
                releaseLock(lockKey);
                acknowledge(entryId);
                return;
            }

            boolean actionClaim = java.util.Set.of("action_claim", "frontier", "assist", "inscribe", "relocate")
                    .contains(request.get("operation").getAsString());
            if (actionClaim && (!config.buildEnabled() || builds.paused())) {
                throw new SnapshotService.SnapshotException("CLAIMS_UNKNOWN", "Physical actions disabled");
            }
            JsonObject snapshot = snapshots.handle(request, builds);
            if (actionClaim && builds.paused()) {
                throw new SnapshotService.SnapshotException("CLAIMS_UNKNOWN", "Physical actions paused");
            }
            String snapshotId = snapshot.get("snapshotId").getAsString();
            String snapshotKey = "festas:ai:snapshot:" + snapshotId;
            String snapshotJson = snapshot.toString();
            if (snapshotJson.getBytes(StandardCharsets.UTF_8).length > MAX_REQUEST_BYTES) {
                throw new SnapshotService.SnapshotException("LIMIT", "Serialized snapshot exceeds the byte limit");
            }
            redis.command("SET", snapshotKey, snapshotJson, "EX", "60");
            JsonObject response = response(requestId, "ok", snapshotKey, null);
            redis.command("SET", replyKey, response.toString(), "EX", "60");
            releaseLock(lockKey);
            acknowledge(entryId);
        } catch (AtlasException exception) {
            publishAtlasError(entryId, requestId, exception.code(), exception.getMessage());
        } catch (WorldMath.WorldException exception) {
            publishWorldError(entryId, requestId, worldOperationFrom(request, payload),
                    exception.code(), exception.getMessage());
        } catch (SnapshotService.SnapshotException exception) {
            if (worldRequest) {
                publishWorldError(entryId, requestId, worldOperationFrom(request, payload),
                        exception.code(), exception.getMessage());
            } else if (atlasRequest) {
                publishAtlasError(entryId, requestId, exception.code(), exception.getMessage());
            } else if (buildRequest) {
                publishBuildError(entryId, requestId, jobIdFrom(request, payload),
                        exception.code(), exception.getMessage());
            } else {
                publishError(entryId, requestId, exception.code(), exception.getMessage());
            }
        } catch (BuildService.BuildException exception) {
            publishBuildError(entryId, requestId, jobIdFrom(request, payload), exception.code(), exception.getMessage(),
                    exception.appliedBlocks(), exception.skippedBlocks(), exception.snapshotRevision(),
                    exception.worldState());
        } catch (Exception exception) {
            if (worldRequest) {
                publishWorldError(entryId, requestId, worldOperationFrom(request, payload),
                        "INTERNAL", "World request failed");
            } else if (atlasRequest) {
                publishAtlasError(entryId, requestId, "INTERNAL", "Atlas request failed");
            } else if (buildRequest) {
                publishBuildError(entryId, requestId, jobIdFrom(request, payload), "INTERNAL", "Build request failed");
            } else {
                publishError(entryId, requestId, "INTERNAL", "Snapshot request failed");
            }
        }
    }

    private synchronized boolean takeRateLimit() {
        long now = System.currentTimeMillis();
        while (!requestTimes.isEmpty() && now - requestTimes.peekFirst() >= 60_000L) requestTimes.removeFirst();
        if (requestTimes.size() >= config.requestsPerMinute()) return false;
        requestTimes.addLast(now);
        return true;
    }

    private void rejectWhenAvailable(String entryId, String payload, String message) {
        String requestId = requestIdFrom(payload);
        if (!validRequestId(requestId)) {
            acknowledge(entryId);
            return;
        }
        try {
            String replyKey = "festas:ai:rpc:reply:" + requestId;
            if (redis.command("GET", replyKey) != null) {
                acknowledge(entryId);
                return;
            }
            String lockKey = "festas:ai:rpc:lock:" + requestId;
            boolean build = isBuildRequest(payload);
            boolean world = isWorldRequest(payload);
            String ttl = lockTtl(build, world);
            Object lock = redis.command("SET", lockKey, entryId, "NX", "PX", ttl);
            if ("OK".equals(lock)) {
                if (isAtlasRequest(payload)) publishAtlasError(entryId, requestId, "LIMIT", message);
                else if (world) publishWorldError(entryId, requestId, worldOperationFrom(null, payload), "LIMIT", message);
                else if (build) publishBuildError(entryId, requestId, jobIdFrom(null, payload), "LIMIT", message);
                else publishError(entryId, requestId, "LIMIT", message);
            }
        } catch (IOException exception) {
            plugin.getLogger().warning("Unable to reject an overloaded bridge request; it remains pending.");
        }
    }

    private void publishError(String entryId, String requestId, String code, String message) {
        if (!validRequestId(requestId)) {
            acknowledge(entryId);
            return;
        }
        String safeCode = List.of("BOUNDS", "CLAIMS_UNKNOWN", "UNLOADED", "LIMIT", "TIMEOUT", "INTERNAL").contains(code)
                ? code : "INTERNAL";
        try {
            JsonObject error = new JsonObject();
            error.addProperty("code", safeCode);
            error.addProperty("message", message.length() > 512 ? message.substring(0, 512) : message);
            JsonObject response = response(requestId, "error", null, error);
            redis.command("SET", "festas:ai:rpc:reply:" + requestId, response.toString(), "EX", "60");
            releaseLock("festas:ai:rpc:lock:" + requestId);
            acknowledge(entryId);
        } catch (IOException exception) {
            plugin.getLogger().warning("Unable to publish a bridge error response; request remains pending.");
        }
    }

    private void publishAtlasError(String entryId, String requestId, String code, String message) {
        if (!validRequestId(requestId)) {
            acknowledge(entryId);
            return;
        }
        String safeCode = List.of("PAUSED", "BOUNDS", "LIMIT", "TIMEOUT", "INTERNAL").contains(code) ? code : "INTERNAL";
        JsonObject error = new JsonObject();
        error.addProperty("code", safeCode);
        error.addProperty("message", message.length() > 512 ? message.substring(0, 512) : message);
        JsonObject response = new JsonObject();
        response.addProperty("schemaVersion", 1);
        response.addProperty("requestId", requestId);
        response.addProperty("status", "error");
        response.add("revision", null);
        response.add("error", error);
        try {
            redis.command("SET", "festas:ai:rpc:reply:" + requestId, response.toString(), "EX", "60");
            releaseLock("festas:ai:rpc:lock:" + requestId);
            acknowledge(entryId);
        } catch (IOException exception) {
            plugin.getLogger().warning("Unable to publish an atlas error response; request remains pending.");
        }
    }

    private void publishWorldError(String entryId, String requestId, String operation, String code, String message) {
        if (!validRequestId(requestId)) {
            acknowledge(entryId);
            return;
        }
        try {
            redis.command("SET", "festas:ai:rpc:reply:" + requestId,
                    WorldMath.errorJson(requestId, operation, code, message), "EX", "60");
            releaseLock("festas:ai:rpc:lock:" + requestId);
            acknowledge(entryId);
        } catch (IOException exception) {
            plugin.getLogger().warning("Unable to publish a world error response; request remains pending.");
        }
    }

    private String lockTtl(boolean build, boolean world) {
        if (build) return Integer.toString(config.buildTimeoutMs() + 30_000);
        return world ? "20000" : "10000";
    }

    private void publishBuildError(String entryId, String requestId, String jobId, String code, String message) {
        publishBuildError(entryId, requestId, jobId, code, message, 0, 0, null, "unchanged");
    }

    private void publishBuildError(String entryId, String requestId, String jobId, String code, String message,
                                   int appliedBlocks, int skippedBlocks, String snapshotRevision, String worldState) {
        if (!validRequestId(requestId) || !validRequestId(jobId)) {
            acknowledge(entryId);
            return;
        }
        String safeCode = List.of("BOUNDS", "CLAIMS_UNKNOWN", "DENIED", "UNLOADED", "LIMIT", "TPS",
                "PLAYER_PRESENT", "PAUSED", "JOURNAL", "NOT_FOUND", "CONFLICT", "TIMEOUT", "INTERNAL")
                .contains(code) ? code : "INTERNAL";
        JsonObject error = new JsonObject();
        error.addProperty("code", safeCode);
        error.addProperty("message", message.length() > 512 ? message.substring(0, 512) : message);
        JsonObject response = new JsonObject();
        response.addProperty("schemaVersion", 2);
        response.addProperty("requestId", requestId);
        response.addProperty("jobId", jobId);
        response.addProperty("status", "error");
        response.addProperty("appliedBlocks", appliedBlocks);
        response.addProperty("skippedBlocks", skippedBlocks);
        if (snapshotRevision == null) response.add("snapshotRevision", null);
        else response.addProperty("snapshotRevision", snapshotRevision);
        response.addProperty("worldState", worldState);
        response.add("error", error);
        try {
            redis.command("SET", "festas:ai:rpc:reply:" + requestId, response.toString(), "EX", "600");
            releaseLock("festas:ai:rpc:lock:" + requestId);
            acknowledge(entryId);
        } catch (IOException exception) {
            plugin.getLogger().warning("Unable to publish a build error response; request remains pending.");
        }
    }

    private void releaseLock(String key) {
        try {
            redis.command("DEL", key);
        } catch (IOException exception) {
            plugin.getLogger().warning("Unable to release a bridge request lock; it will expire automatically.");
        }
    }

    private JsonObject response(String requestId, String status, String snapshotKey, JsonObject error) {
        JsonObject response = new JsonObject();
        response.addProperty("schemaVersion", 1);
        response.addProperty("requestId", requestId);
        response.addProperty("status", status);
        if (snapshotKey == null) response.add("snapshotKey", null);
        else response.addProperty("snapshotKey", snapshotKey);
        if (error == null) response.add("error", null);
        else response.add("error", error);
        return response;
    }

    private synchronized void acknowledge(String entryId) {
        if (entryId == null) return;
        try {
            redis.command("XACK", STREAM, GROUP, entryId);
            acknowledgedSinceTrim += 1;
            if (acknowledgedSinceTrim >= 100 && trimIfIdle()) acknowledgedSinceTrim = 0;
        } catch (IOException | RuntimeException exception) {
            plugin.getLogger().warning("Unable to acknowledge a completed bridge request.");
        }
    }

    private boolean trimIfIdle() throws IOException {
        Object response = redis.command("XINFO", "GROUPS", STREAM);
        if (!(response instanceof List<?> groups) || groups.isEmpty()) return false;
        for (Object groupValue : groups) {
            if (!(groupValue instanceof List<?> fields)) return false;
            for (int index = 0; index + 1 < fields.size(); index += 2) {
                if ("pending".equals(string(fields.get(index)))
                        && Long.parseLong(string(fields.get(index + 1))) > 0) return false;
            }
        }
        redis.command("XTRIM", STREAM, "MAXLEN", "~", "10000");
        return true;
    }

    private static String extractPayload(Object fieldsValue) {
        if (!(fieldsValue instanceof List<?> fields)) return null;
        for (int index = 0; index + 1 < fields.size(); index += 2) {
            if ("payload".equals(string(fields.get(index)))) return string(fields.get(index + 1));
        }
        return null;
    }

    private static String string(Object value) {
        return value == null ? null : value.toString();
    }

    private static String requestIdFrom(String payload) {
        try {
            JsonObject request = JsonParser.parseString(payload).getAsJsonObject();
            return request.has("requestId") ? request.get("requestId").getAsString() : null;
        } catch (RuntimeException exception) {
            return null;
        }
    }

    private static boolean isBuildRequest(String payload) {
        try {
            JsonObject request = JsonParser.parseString(payload).getAsJsonObject();
            return request.has("operation") && request.get("operation").getAsString().startsWith("build.");
        } catch (RuntimeException exception) {
            return false;
        }
    }

    private static boolean isAtlasRequest(String payload) {
        try {
            JsonObject request = JsonParser.parseString(payload).getAsJsonObject();
            return request.has("operation") && request.get("operation").getAsString().startsWith("atlas.");
        } catch (RuntimeException exception) {
            return false;
        }
    }

    private static boolean isWorldRequest(String payload) {
        try {
            JsonObject request = JsonParser.parseString(payload).getAsJsonObject();
            return request.has("operation") && request.get("operation").getAsString().startsWith("world.");
        } catch (RuntimeException exception) {
            return false;
        }
    }

    private static String worldOperationFrom(JsonObject request, String payload) {
        try {
            JsonObject parsed = request == null ? JsonParser.parseString(payload).getAsJsonObject() : request;
            return WorldMath.operationOrUnknown(parsed.get("operation").getAsString());
        } catch (RuntimeException exception) {
            return WorldMath.OP_UNKNOWN;
        }
    }

    private static String jobIdFrom(JsonObject request, String payload) {
        try {
            JsonObject parsed = request == null ? JsonParser.parseString(payload).getAsJsonObject() : request;
            String jobId = parsed.get("jobId").getAsString();
            return validRequestId(jobId) ? jobId.toLowerCase(Locale.ROOT) : null;
        } catch (RuntimeException exception) {
            return null;
        }
    }

    private static boolean validRequestId(String requestId) {
        if (requestId == null) return false;
        try {
            return UUID.fromString(requestId).toString().equals(requestId.toLowerCase(Locale.ROOT));
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }
}
