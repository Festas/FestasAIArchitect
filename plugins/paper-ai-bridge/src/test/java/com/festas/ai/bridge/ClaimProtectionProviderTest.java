package com.festas.ai.bridge;

import org.bukkit.World;

import java.lang.reflect.Proxy;
import java.util.UUID;

import static com.festas.ai.bridge.ClaimProtectionAdapter.ProtectionSystem;
import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

public final class ClaimProtectionProviderTest {
    private static final UUID BOT_ID = UUID.fromString("6bcb5d3d-54ed-42bb-8e68-ae8ef9d4db62");

    public static void main(String[] args) {
        landsProviderChecksTheConfiguredIdentity();
        worldGuardProviderChecksTheConfiguredIdentity();
        providerVersionsAreRestrictedToVerifiedLines();
        claimChangesInvalidateTheirSnapshot();
    }

    private static void landsProviderChecksTheConfiguredIdentity() {
        World world = fakeWorld();
        UUID[] checkedBot = new UUID[1];
        World[] checkedWorld = new World[1];
        int[] checkedPosition = new int[3];
        LandsClaimProtectionAdapter adapter = new LandsClaimProtectionAdapter(
                (botId, checked, x, y, z) -> {
                    checkedBot[0] = botId;
                    checkedWorld[0] = checked;
                    checkedPosition[0] = x;
                    checkedPosition[1] = y;
                    checkedPosition[2] = z;
                    return true;
                }
        );

        check(adapter.check(BOT_ID, world, -17, 64, 31) == Status.ALLOWED, "Lands allow mapping");
        check(BOT_ID.equals(checkedBot[0]), "Lands must check the configured bot UUID");
        check(world == checkedWorld[0], "Lands must check the requested world");
        check(checkedPosition[0] == -17 && checkedPosition[1] == 64 && checkedPosition[2] == 31,
                "Lands must check the requested block");
        check(adapter.contractVersion() == 2 && !adapter.revision().isBlank(), "Lands v2 revision");
        check(adapter.protectionSystem() == ProtectionSystem.LANDS, "Lands provider identity");
        check(new LandsClaimProtectionAdapter((id, w, x, y, z) -> false)
                        .check(BOT_ID, world, 0, 0, 0) == Status.PROTECTED,
                "Lands denial maps to protected");
        check(new LandsClaimProtectionAdapter((id, w, x, y, z) -> null)
                        .check(BOT_ID, world, 0, 0, 0) == Status.UNKNOWN,
                "Lands missing data maps to unknown");
        check(new LandsClaimProtectionAdapter((id, w, x, y, z) -> {
            throw new IllegalStateException("fake API failure");
        }).check(BOT_ID, world, 0, 0, 0) == Status.UNKNOWN, "Lands failures map to unknown");
        check(adapter.check(null, world, 0, 0, 0) == Status.UNKNOWN, "Lands missing identity blocks");
    }

    private static void worldGuardProviderChecksTheConfiguredIdentity() {
        World world = fakeWorld();
        UUID[] checkedBot = new UUID[1];
        World[] checkedWorld = new World[1];
        int[] checkedPosition = new int[3];
        WorldGuardClaimProtectionAdapter adapter = new WorldGuardClaimProtectionAdapter(
                (botId, checked, x, y, z) -> {
                    checkedBot[0] = botId;
                    checkedWorld[0] = checked;
                    checkedPosition[0] = x;
                    checkedPosition[1] = y;
                    checkedPosition[2] = z;
                    return true;
                }
        );

        check(adapter.check(BOT_ID, world, -17, 64, 31) == Status.ALLOWED, "WorldGuard allow mapping");
        check(BOT_ID.equals(checkedBot[0]), "WorldGuard must check the configured bot UUID");
        check(world == checkedWorld[0], "WorldGuard must check the requested world");
        check(checkedPosition[0] == -17 && checkedPosition[1] == 64 && checkedPosition[2] == 31,
                "WorldGuard must check the requested block");
        check(adapter.contractVersion() == 2 && !adapter.revision().isBlank(), "WorldGuard v2 revision");
        check(adapter.protectionSystem() == ProtectionSystem.WORLD_GUARD, "WorldGuard provider identity");
        check(new WorldGuardClaimProtectionAdapter((id, w, x, y, z) -> false)
                        .check(BOT_ID, world, 0, 0, 0) == Status.PROTECTED,
                "WorldGuard denial maps to protected");
        check(new WorldGuardClaimProtectionAdapter((id, w, x, y, z) -> null)
                        .check(BOT_ID, world, 0, 0, 0) == Status.UNKNOWN,
                "WorldGuard missing data maps to unknown");
        check(new WorldGuardClaimProtectionAdapter((id, w, x, y, z) -> {
            throw new IllegalStateException("fake API failure");
        }).check(BOT_ID, world, 0, 0, 0) == Status.UNKNOWN, "WorldGuard failures map to unknown");
        check(adapter.check(BOT_ID, null, 0, 0, 0) == Status.UNKNOWN, "WorldGuard missing world blocks");
    }

    private static void providerVersionsAreRestrictedToVerifiedLines() {
        LandsClaimProtectionAdapter lands = new LandsClaimProtectionAdapter((id, world, x, y, z) -> true);
        check(lands.supportsPluginVersion("v8.1.0"), "Lands v prefix");
        check(lands.supportsPluginVersion("8.1.99"), "Lands patch compatibility");
        check(!lands.supportsPluginVersion("8.2.0"), "Lands minor version must not be assumed");
        check(!lands.supportsPluginVersion("v7.25.4"), "Lands older line must not be assumed");

        WorldGuardClaimProtectionAdapter worldGuard =
                new WorldGuardClaimProtectionAdapter((id, world, x, y, z) -> true);
        check(worldGuard.supportsPluginVersion("7.0.18+2392-fa605e6"), "WorldGuard build metadata");
        check(worldGuard.supportsPluginVersion("v7.0.18+2392-fa605e6"), "WorldGuard v prefix");
        check(worldGuard.supportsPluginVersion("7.0.99"), "WorldGuard patch compatibility");
        check(!worldGuard.supportsPluginVersion("7.1.0"), "WorldGuard minor version must not be assumed");
        check(!worldGuard.supportsPluginVersion("6.2.0"), "WorldGuard older API must not be assumed");
    }

    private static void claimChangesInvalidateTheirSnapshot() {
        SnapshotService.requireSameClaimStatus(Status.ALLOWED, Status.ALLOWED);
        SnapshotService.requireSameClaimStatus(Status.PROTECTED, Status.PROTECTED);
        boolean rejected = false;
        try {
            SnapshotService.requireSameClaimStatus(Status.ALLOWED, Status.PROTECTED);
        } catch (SnapshotService.SnapshotException exception) {
            rejected = "CLAIMS_UNKNOWN".equals(exception.code());
        }
        check(rejected, "claim changes during snapshot capture must fail closed");

        SnapshotService.requireClaimVerificationLimit(512, 512);
        rejected = false;
        try {
            SnapshotService.requireClaimVerificationLimit(513, 512);
        } catch (SnapshotService.SnapshotException exception) {
            rejected = "LIMIT".equals(exception.code());
        }
        check(rejected, "claim verification must remain within its per-tick bound");
    }

    private static World fakeWorld() {
        return (World) Proxy.newProxyInstance(
                World.class.getClassLoader(),
                new Class<?>[]{World.class},
                (proxy, method, args) -> {
                    Class<?> type = method.getReturnType();
                    if (type == boolean.class) return false;
                    if (type == byte.class) return (byte) 0;
                    if (type == short.class) return (short) 0;
                    if (type == int.class) return 0;
                    if (type == long.class) return 0L;
                    if (type == float.class) return 0.0f;
                    if (type == double.class) return 0.0d;
                    if (type == char.class) return '\0';
                    return null;
                }
        );
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
