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
    private final JavaPlugin plugin;
    private final BridgeConfig config;
    private final SnapshotService snapshots;
    private final RedisRespClient redis;
    private final ThreadPoolExecutor jobs;
    private final ArrayDeque<Long> requestTimes = new ArrayDeque<>();
    private int acknowledgedSinceTrim;
    private volatile boolean running;
    private Thread poller;

    BridgeWorker(JavaPlugin plugin, BridgeConfig config, SnapshotService snapshots) {
        this.plugin = plugin;
        this.config = config;
        this.snapshots = snapshots;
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
                if (payload.getBytes(StandardCharsets.UTF_8).length > MAX_REQUEST_BYTES) {
                    rejectWhenAvailable(entryId, payload, "Request payload exceeds the byte limit");
                    continue;
                }
                try {
                    jobs.execute(() -> process(entryId, payload));
                } catch (java.util.concurrent.RejectedExecutionException exception) {
                    rejectWhenAvailable(entryId, payload, "Snapshot job capacity is full");
                }
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
                return;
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
        return (List<Object>) entry;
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
            Object lock = redis.command("SET", lockKey, entryId, "NX", "PX", "10000");
            if (!"OK".equals(lock)) return;

            JsonObject request = JsonParser.parseString(payload).getAsJsonObject();
            Instant deadline = Instant.parse(request.get("deadline").getAsString());
            if (!Instant.now().isBefore(deadline)) {
                throw new SnapshotService.SnapshotException("TIMEOUT", "Request deadline has expired");
            }
            if (!takeRateLimit()) {
                throw new SnapshotService.SnapshotException("LIMIT", "Bridge request rate limit exceeded");
            }

            JsonObject snapshot = snapshots.handle(request);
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
        } catch (SnapshotService.SnapshotException exception) {
            publishError(entryId, requestId, exception.code(), exception.getMessage());
        } catch (Exception exception) {
            publishError(entryId, requestId, "INTERNAL", "Snapshot request failed");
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
            Object lock = redis.command("SET", lockKey, entryId, "NX", "PX", "10000");
            if ("OK".equals(lock)) publishError(entryId, requestId, "LIMIT", message);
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

    private static boolean validRequestId(String requestId) {
        if (requestId == null) return false;
        try {
            return UUID.fromString(requestId).toString().equals(requestId.toLowerCase(Locale.ROOT));
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }
}
