package com.festas.ai.bridge;

import org.bukkit.World;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static com.festas.ai.bridge.ClaimProtectionAdapter.ProtectionSystem;
import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

public final class ClaimProtectionServiceTest {
    private static final UUID BOT_ID = UUID.fromString("6bcb5d3d-54ed-42bb-8e68-ae8ef9d4db62");

    public static void main(String[] args) {
        missingAndDisabledAdaptersAreUnknown();
        eachProtectionSystemIsChecked();
        denialsAndUnknownsCannotBeOverridden();
        revisionsTrackChangesAndRestartCoverage();
        boundsOnlyRequiresNoInstalledProtection();
    }

    private static void missingAndDisabledAdaptersAreUnknown() {
        MutableSource source = new MutableSource();
        source.install(ProtectionSystem.LANDS, true);
        ClaimProtectionService service = service(source, false);
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN, "missing Lands adapter must be unknown");

        source.registrations.add(registration(new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED), false));
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN, "disabled adapter must be unknown");

        source.registrations.clear();
        source.install(ProtectionSystem.WORLD_GUARD, false);
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN, "disabled protection plugin must be unknown");

        source.installed.remove(ProtectionSystem.LANDS);
        source.install(ProtectionSystem.WORLD_GUARD, true);
        source.registrations.add(registration(new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.ALLOWED), true));
        source.registrations.add(registration(new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.ALLOWED), true));
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN, "ambiguous adapter coverage must be unknown");

        check(service(new MutableSource(), true).check(null, 0, 64, 0) == Status.UNKNOWN,
                "required coverage with no installed protection plugin must be unknown");
        MutableSource mismatched = new MutableSource();
        mismatched.install(ProtectionSystem.LANDS, true);
        mismatched.registrations.add(registration(new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED), true));
        mismatched.registrations.add(registration(new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.ALLOWED), true));
        check(service(mismatched, false).check(null, 0, 64, 0) == Status.UNKNOWN,
                "an orphan provider must not be ignored beside another provider");
    }

    private static void eachProtectionSystemIsChecked() {
        MutableSource landsOnly = new MutableSource();
        landsOnly.install(ProtectionSystem.LANDS, true);
        FakeAdapter landsAdapter = new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED);
        landsOnly.registrations.add(registration(landsAdapter, true));
        check(service(landsOnly, false).check(null, 0, 64, 0) == Status.ALLOWED, "Lands-only coverage");
        check(BOT_ID.equals(landsAdapter.checkedBotId), "the configured bot UUID must be checked");

        MutableSource worldGuardOnly = new MutableSource();
        worldGuardOnly.install(ProtectionSystem.WORLD_GUARD, true);
        worldGuardOnly.registrations.add(registration(
                new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.ALLOWED), true
        ));
        check(service(worldGuardOnly, false).check(null, 0, 64, 0) == Status.ALLOWED, "WorldGuard-only coverage");
    }

    private static void denialsAndUnknownsCannotBeOverridden() {
        MutableSource source = new MutableSource();
        source.install(ProtectionSystem.LANDS, true);
        source.install(ProtectionSystem.WORLD_GUARD, true);
        source.registrations.add(registration(new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED), true));
        source.registrations.add(registration(new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.ALLOWED), true));
        ClaimProtectionService service = service(source, false);
        check(service.check(null, 0, 64, 0) == Status.ALLOWED, "both systems must allow");

        source.registrations.set(1, registration(
                new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.PROTECTED), true
        ));
        check(service.check(null, 0, 64, 0) == Status.PROTECTED, "a denial must override an allow");

        source.registrations.set(1, registration(
                new FakeAdapter(ProtectionSystem.WORLD_GUARD, Status.UNKNOWN), true
        ));
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN, "an unknown result must prevent an allow");

        source.registrations.set(0, registration(
                new FakeAdapter(ProtectionSystem.LANDS, Status.PROTECTED), true
        ));
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN,
                "incomplete coverage must remain unknown even if another system denies");
    }

    private static void revisionsTrackChangesAndRestartCoverage() {
        MutableSource source = new MutableSource();
        source.install(ProtectionSystem.LANDS, true);
        FakeAdapter adapter = new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED);
        source.registrations.add(registration(adapter, true));
        ClaimProtectionService service = service(source, false);
        ClaimProtectionService.Snapshot captured = service.snapshot();
        String before = captured.revision();

        adapter.revision = "changed";
        String after = service.revision();
        check(!before.equals(after), "adapter revision changes must invalidate an in-flight snapshot");
        check(captured.check(null, 0, 64, 0) == Status.ALLOWED,
                "claim checks in one snapshot must use its captured adapter set");
        check(!after.equals(new ClaimProtectionService(source, false,
                        UUID.fromString("0e1e1dc8-3d3f-4b03-935e-1e9abdb6d958")).revision()),
                "claim revision must bind the bot identity");

        source.registrations.clear();
        check(service.check(null, 0, 64, 0) == Status.UNKNOWN, "a restarted plugin without its adapter must be unknown");
        source.registrations.add(registration(adapter, true));
        check(service.check(null, 0, 64, 0) == Status.ALLOWED, "reloaded compatible adapter must restore coverage");
    }

    private static void boundsOnlyRequiresNoInstalledProtection() {
        check(service(new MutableSource(), false).check(null, 0, 64, 0) == Status.ALLOWED,
                "bounds-only is allowed only when no supported protection plugin is installed");

        MutableSource source = new MutableSource();
        source.install(ProtectionSystem.LANDS, true);
        check(service(source, false).check(null, 0, 64, 0) == Status.UNKNOWN,
                "installed Lands must not fall through to bounds-only allow");
        ClaimProtectionService noBotIdentity = new ClaimProtectionService(source, false, null);
        source.registrations.add(registration(new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED), true));
        check(noBotIdentity.check(null, 0, 64, 0) == Status.UNKNOWN,
                "claim permissions without the dedicated bot UUID must be unknown");

        source.registrations.clear();
        source.registrations.add(registration(
                new FakeAdapter(ProtectionSystem.LANDS, Status.ALLOWED, false), true
        ));
        check(service(source, false).check(null, 0, 64, 0) == Status.UNKNOWN,
                "unsupported plugin versions must be unknown");
    }

    private static ClaimProtectionService service(MutableSource source, boolean required) {
        return new ClaimProtectionService(source, required, BOT_ID);
    }

    private static ClaimProtectionService.Registration registration(
            ClaimProtectionAdapter adapter, boolean enabled
    ) {
        return new ClaimProtectionService.Registration(adapter, enabled);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static final class MutableSource implements ClaimProtectionService.Source {
        private final Map<ProtectionSystem, ClaimProtectionService.InstalledPlugin> installed =
                new EnumMap<>(ProtectionSystem.class);
        private final List<ClaimProtectionService.Registration> registrations = new ArrayList<>();

        private void install(ProtectionSystem system, boolean enabled) {
            installed.put(system, new ClaimProtectionService.InstalledPlugin("test-version", enabled));
        }

        @Override
        public Map<ProtectionSystem, ClaimProtectionService.InstalledPlugin> installedPlugins() {
            return installed;
        }

        @Override
        public List<ClaimProtectionService.Registration> registrations() {
            return registrations;
        }
    }

    private static final class FakeAdapter implements ClaimProtectionAdapter {
        private final ProtectionSystem system;
        private final Status status;
        private final boolean compatible;
        private String revision = "test-revision";
        private UUID checkedBotId;

        private FakeAdapter(ProtectionSystem system, Status status) {
            this(system, status, true);
        }

        private FakeAdapter(ProtectionSystem system, Status status, boolean compatible) {
            this.system = system;
            this.status = status;
            this.compatible = compatible;
        }

        @Override
        public int contractVersion() {
            return CONTRACT_VERSION;
        }

        @Override
        public ProtectionSystem protectionSystem() {
            return system;
        }

        @Override
        public boolean supportsPluginVersion(String installedVersion) {
            return compatible && "test-version".equals(installedVersion);
        }

        @Override
        public Status check(UUID botId, World world, int x, int y, int z) {
            checkedBotId = botId;
            return status;
        }

        @Override
        public String revision() {
            return revision;
        }
    }
}
