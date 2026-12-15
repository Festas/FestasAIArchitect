package com.festas.ai.bridge;

import org.bukkit.configuration.file.FileConfiguration;

import java.util.UUID;

record BridgeConfig(
        String redisHost,
        int redisPort,
        String redisUsername,
        String redisPassword,
        boolean redisTls,
        int redisDatabase,
        String keyPrefix,
        String consumer,
        String world,
        int minX,
        int maxX,
        int minY,
        int maxY,
        int minZ,
        int maxZ,
        int maxChunksPerRequest,
        int maxChunksPerTick,
        int maxBlocksPerRequest,
        int maxConcurrentJobs,
        int requestTimeoutMs,
        int requestsPerMinute,
        double minimumTps,
        boolean claimsRequired,
        UUID claimBotId
) {
    static BridgeConfig load(FileConfiguration config) {
        String configuredClaimBotId = config.getString("claimProtection.bot-uuid", "");
        if (configuredClaimBotId == null) {
            throw new IllegalArgumentException("Invalid claim protection bot UUID");
        }
        String claimBotId = configuredClaimBotId.trim();
        UUID parsedClaimBotId = null;
        if (!claimBotId.isBlank()) {
            try {
                parsedClaimBotId = UUID.fromString(claimBotId);
                if (!parsedClaimBotId.toString().equalsIgnoreCase(claimBotId)) {
                    throw new IllegalArgumentException("Invalid claim protection bot UUID");
                }
            } catch (IllegalArgumentException exception) {
                throw new IllegalArgumentException("Invalid claim protection bot UUID");
            }
        }
        BridgeConfig result = new BridgeConfig(
                config.getString("redis.host", "").trim(),
                config.getInt("redis.port", -1),
                config.getString("redis.username", ""),
                config.getString("redis.password", ""),
                config.getBoolean("redis.tls", false),
                config.getInt("redis.database", -1),
                config.getString("redis.key-prefix", ""),
                config.getString("redis.consumer", ""),
                config.getString("settlementBounds.world", ""),
                config.getInt("settlementBounds.minX", 1),
                config.getInt("settlementBounds.maxX", 0),
                config.getInt("settlementBounds.minY", 1),
                config.getInt("settlementBounds.maxY", 0),
                config.getInt("settlementBounds.minZ", 1),
                config.getInt("settlementBounds.maxZ", 0),
                config.getInt("performance.max-chunks-per-request", 0),
                config.getInt("performance.max-chunks-per-tick", 0),
                config.getInt("performance.max-blocks-per-request", 0),
                config.getInt("performance.max-concurrent-snapshot-jobs", 0),
                config.getInt("performance.request-timeout-ms", 0),
                config.getInt("performance.requests-per-minute", 0),
                config.getDouble("performance.minimum-tps", 0),
                config.getBoolean("claimProtection.required", false),
                parsedClaimBotId
        );
        result.validate();
        return result;
    }

    private void validate() {
        if (redisHost.isBlank() || redisPort < 1 || redisPort > 65535
                || redisDatabase < 0 || redisDatabase > 15
                || (!redisUsername.isBlank() && redisPassword.isBlank())
                || !"festas:ai".equals(keyPrefix) || !consumer.matches("[A-Za-z0-9._-]{1,64}")) {
            throw new IllegalArgumentException("Invalid private Redis configuration");
        }
        if (world.isBlank() || world.length() > 128 || minX > maxX || minY > maxY || minZ > maxZ
                || minX < -29_999_984 || maxX > 29_999_984
                || minZ < -29_999_984 || maxZ > 29_999_984) {
            throw new IllegalArgumentException("Invalid settlement bounds");
        }
        if (maxChunksPerRequest < 1 || maxChunksPerRequest > 16
                || maxChunksPerTick < 1 || maxChunksPerTick > maxChunksPerRequest
                || maxBlocksPerRequest < 1 || maxBlocksPerRequest > 65_536
                || maxConcurrentJobs < 1 || maxConcurrentJobs > 2
                || requestTimeoutMs < 100 || requestTimeoutMs > 5_000
                || requestsPerMinute < 1 || requestsPerMinute > 30
                || minimumTps < 1 || minimumTps > 20) {
            throw new IllegalArgumentException("Invalid or unsafe Paper bridge performance limits");
        }
    }

    boolean contains(String requestedWorld, int x, int y, int z) {
        return world.equals(requestedWorld)
                && x >= minX && x <= maxX
                && y >= minY && y <= maxY
                && z >= minZ && z <= maxZ;
    }
}
