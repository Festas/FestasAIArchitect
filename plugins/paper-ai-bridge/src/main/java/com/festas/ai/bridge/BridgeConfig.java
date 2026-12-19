package com.festas.ai.bridge;

import org.bukkit.configuration.file.FileConfiguration;

import java.util.UUID;
import java.util.List;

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
        boolean worldBorderMode,
        int spawnProtectionRadius,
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
        UUID claimBotId,
        boolean buildEnabled,
        long maxBuildVolume,
        int maxBuildBlocksPerTick,
        int buildTimeoutMs,
        List<String> allowedBuildMaterials,
        List<String> replaceableBuildMaterials,
        boolean allowClearing,
        boolean replaceOwnBuilds,
        boolean displaceWater,
        boolean livingDetails,
        boolean allowOperatorBot,
        int buildReach,
        BridgeZone architectZone,
        boolean atlasEnabled,
        boolean atlasTrail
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
                config.getBoolean("world-border-mode", false),
                config.getInt("spawn-protection-radius", 256),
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
                parsedClaimBotId,
                config.getBoolean("build.enabled", false),
                config.getLong("build.max-volume", 262_144L),
                config.getInt("build.max-blocks-per-tick", 64),
                config.getInt("build.timeout-ms", 300_000),
                List.copyOf(config.getStringList("build.allowed-materials")),
                List.copyOf(config.getStringList("build.replaceable-materials")),
                config.getBoolean("build.allow-clearing", false),
                config.getBoolean("build.replace-own-builds", false),
                config.getBoolean("build.displace-water", false),
                config.getBoolean("build.living-details", false),
                config.getBoolean("build.allow-operator-bot", false),
                config.getInt("build.reach", 6),
                new BridgeZone(
                        config.getString("architect.zone.world", config.getString("settlementBounds.world", "")),
                        config.getInt("architect.zone.minX", config.getInt("settlementBounds.minX", 1)),
                        config.getInt("architect.zone.maxX", config.getInt("settlementBounds.maxX", 0)),
                        config.getInt("architect.zone.minY", config.getInt("settlementBounds.minY", 1)),
                        config.getInt("architect.zone.maxY", config.getInt("settlementBounds.maxY", 0)),
                        config.getInt("architect.zone.minZ", config.getInt("settlementBounds.minZ", 1)),
                        config.getInt("architect.zone.maxZ", config.getInt("settlementBounds.maxZ", 0))
                ),
                config.getBoolean("atlas.enabled", false),
                config.getBoolean("atlas.trail", false)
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
        if (spawnProtectionRadius < 256 || spawnProtectionRadius > 29_999_984
                || world.isBlank() || world.length() > 128 || minX > maxX || minY > maxY || minZ > maxZ
                || minX < -29_999_984 || maxX > 29_999_984
                || minZ < -29_999_984 || maxZ > 29_999_984) {
            throw new IllegalArgumentException("Invalid settlement bounds");
        }
        if (maxChunksPerRequest < 1 || maxChunksPerRequest > 16
                || maxChunksPerTick < 1 || maxChunksPerTick > maxChunksPerRequest
                || maxBlocksPerRequest < 1 || maxBlocksPerRequest > 65_536
                || maxConcurrentJobs < 1 || maxConcurrentJobs > 2
                || requestTimeoutMs < 100 || requestTimeoutMs > 5_000
                || requestsPerMinute < 1 || requestsPerMinute > 90
                || !Double.isFinite(minimumTps) || minimumTps < 1 || minimumTps > 20) {
            throw new IllegalArgumentException("Invalid or unsafe Paper bridge performance limits");
        }
        if (maxBuildVolume < 1 || maxBuildVolume > 262_144L
                || maxBuildBlocksPerTick < 1 || maxBuildBlocksPerTick > 4_096
                || buildTimeoutMs < 1_000 || buildTimeoutMs > 300_000
                || buildReach < 1 || buildReach > 96
                || (buildEnabled && allowedBuildMaterials.isEmpty())) {
            throw new IllegalArgumentException("Invalid or unsafe Paper bridge build limits");
        }
        architectZone.validate();
        if (buildEnabled) {
            BuildRules.normalizeAllowedMaterials(allowedBuildMaterials);
            BuildRules.normalizeReplaceableMaterials(replaceableBuildMaterials);
        }
        if (allowClearing && replaceableBuildMaterials.isEmpty()) {
            throw new IllegalArgumentException("Clearing requires replaceable build materials");
        }
    }

    boolean contains(String requestedWorld, int x, int y, int z) {
        return world.equals(requestedWorld)
                && y >= minY && y <= maxY
                && (worldBorderMode
                    ? x >= -29_999_984 && x < 29_999_984 && z >= -29_999_984 && z < 29_999_984
                    : x >= minX && x <= maxX && z >= minZ && z <= maxZ);
    }

    boolean containsBuildZone(String requestedWorld, int x, int y, int z) {
        return contains(requestedWorld, x, y, z)
                && (worldBorderMode || architectZone.contains(requestedWorld, x, y, z));
    }
}

record BridgeZone(String world, int minX, int maxX, int minY, int maxY, int minZ, int maxZ) {
    void validate() {
        if (world == null || world.isBlank() || world.length() > 128
                || minX > maxX || minY > maxY || minZ > maxZ
                || minX < -29_999_984 || maxX > 29_999_984
                || minZ < -29_999_984 || maxZ > 29_999_984) {
            throw new IllegalArgumentException("Invalid architect.zone bounds");
        }
    }

    boolean contains(String requestedWorld, int x, int y, int z) {
        return world.equals(requestedWorld)
                && x >= minX && x <= maxX && y >= minY && y <= maxY
                && z >= minZ && z <= maxZ;
    }
}
