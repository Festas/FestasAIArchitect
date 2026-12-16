package com.festas.ai.bridge;

import org.bukkit.World;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.RegisteredServiceProvider;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static com.festas.ai.bridge.ClaimProtectionAdapter.ProtectionSystem;
import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

final class ClaimProtectionService {
    interface Source {
        Map<ProtectionSystem, InstalledPlugin> installedPlugins();

        List<Registration> registrations();
    }

    record InstalledPlugin(String version, boolean enabled) {}

    record Registration(ClaimProtectionAdapter adapter, boolean providerEnabled) {}

    private final Source source;
    private final boolean required;
    private final UUID botId;

    ClaimProtectionService(FestasAIBridge plugin, BridgeConfig config) {
        this(new BukkitSource(plugin), config.claimsRequired(), config.claimBotId());
    }

    ClaimProtectionService(Source source, boolean required, UUID botId) {
        this.source = source;
        this.required = required;
        this.botId = botId;
    }

    Status check(World world, int x, int y, int z) {
        return snapshot().check(world, x, y, z);
    }

    Snapshot snapshot() {
        Coverage coverage = coverage();
        return new Snapshot(coverage, revision(coverage), botId);
    }

    String revision() {
        return snapshot().revision();
    }

    private String revision(Coverage coverage) {
        if (coverage.requiredButUnspecified()) return "claims-v2-unknown";
        if (coverage.systems().isEmpty()) return "claims-v2-bounds-only";
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update((botId == null ? "bot:missing" : "bot:" + botId).getBytes(StandardCharsets.UTF_8));
            for (SystemCoverage system : coverage.systems()) {
                digest.update(system.fingerprint().getBytes(StandardCharsets.UTF_8));
                digest.update((byte) '\n');
            }
            return "claims-v2:" + HexFormat.of().formatHex(digest.digest());
        } catch (NoSuchAlgorithmException exception) {
            return "claims-v2-unknown";
        }
    }

    private Coverage coverage() {
        try {
            Map<ProtectionSystem, InstalledPlugin> installed = new EnumMap<>(ProtectionSystem.class);
            installed.putAll(source.installedPlugins());
            List<Registration> registrations = List.copyOf(source.registrations());
            if (registrations.stream().anyMatch(registration -> registration.adapter() == null
                    || !installed.containsKey(registration.adapter().protectionSystem()))) {
                return new Coverage(List.of(), true);
            }
            if (installed.isEmpty() && required) return new Coverage(List.of(), true);

            List<SystemCoverage> systems = new ArrayList<>();
            for (ProtectionSystem system : ProtectionSystem.values()) {
                InstalledPlugin plugin = installed.get(system);
                if (plugin == null) continue;
                List<Registration> matches = registrations.stream()
                        .filter(registration -> registration.adapter() != null
                                && registration.adapter().protectionSystem() == system)
                        .toList();
                ClaimProtectionAdapter adapter = null;
                String fingerprint = system.name() + ":" + plugin.version() + ":" + plugin.enabled()
                        + ":providers=" + matches.size();
                if (matches.size() == 1) {
                    Registration registration = matches.get(0);
                    ClaimProtectionAdapter candidate = registration.adapter();
                    boolean compatible = registration.providerEnabled()
                            && plugin.enabled()
                            && plugin.version() != null
                            && !plugin.version().isBlank()
                            && candidate.contractVersion() == ClaimProtectionAdapter.CONTRACT_VERSION
                            && candidate.supportsPluginVersion(plugin.version());
                    String adapterRevision = null;
                    if (compatible) {
                        try {
                            adapterRevision = candidate.revision();
                        } catch (RuntimeException ignored) {
                            compatible = false;
                        }
                    }
                    if (adapterRevision == null || adapterRevision.isBlank() || adapterRevision.length() > 128) {
                        compatible = false;
                    }
                    fingerprint += ":compatible=" + compatible + ":revision=" + adapterRevision;
                    if (compatible) adapter = candidate;
                }
                systems.add(new SystemCoverage(system, adapter, fingerprint));
            }
            return new Coverage(systems, false);
        } catch (RuntimeException | LinkageError exception) {
            return new Coverage(List.of(), true);
        }
    }

    private record SystemCoverage(ProtectionSystem system, ClaimProtectionAdapter adapter, String fingerprint) {}

    private record Coverage(List<SystemCoverage> systems, boolean requiredButUnspecified) {
        private Coverage {
            systems = systems.stream().sorted(Comparator.comparing(SystemCoverage::system)).toList();
        }
    }

    static final class Snapshot {
        private final Coverage coverage;
        private final String revision;
        private final UUID botId;

        private Snapshot(Coverage coverage, String revision, UUID botId) {
            this.coverage = coverage;
            this.revision = revision;
            this.botId = botId;
        }

        Status check(World world, int x, int y, int z) {
            if (coverage.requiredButUnspecified() || "claims-v2-unknown".equals(revision)) return Status.UNKNOWN;
            if (coverage.systems().isEmpty()) return Status.ALLOWED;
            if (botId == null) return Status.UNKNOWN;

            boolean unknown = false;
            boolean protectedLocation = false;
            for (SystemCoverage system : coverage.systems()) {
                if (system.adapter() == null) {
                    unknown = true;
                    continue;
                }
                Status status;
                try {
                    status = system.adapter().check(botId, world, x, y, z);
                } catch (RuntimeException | LinkageError exception) {
                    status = Status.UNKNOWN;
                }
                if (status == Status.PROTECTED) protectedLocation = true;
                else if (status != Status.ALLOWED) unknown = true;
            }
            if (unknown) return Status.UNKNOWN;
            return protectedLocation ? Status.PROTECTED : Status.ALLOWED;
        }

        String revision() {
            return revision;
        }
    }

    private static final class BukkitSource implements Source {
        private final FestasAIBridge plugin;

        private BukkitSource(FestasAIBridge plugin) {
            this.plugin = plugin;
        }

        @Override
        public Map<ProtectionSystem, InstalledPlugin> installedPlugins() {
            Map<ProtectionSystem, InstalledPlugin> result = new EnumMap<>(ProtectionSystem.class);
            for (ProtectionSystem system : ProtectionSystem.values()) {
                Plugin protectionPlugin = plugin.getServer().getPluginManager().getPlugin(system.pluginName());
                if (protectionPlugin != null) {
                    result.put(system, new InstalledPlugin(
                            protectionPlugin.getDescription().getVersion(), protectionPlugin.isEnabled()
                    ));
                }
            }
            return result;
        }

        @Override
        public List<Registration> registrations() {
            List<Registration> result = new ArrayList<>();
            for (RegisteredServiceProvider<ClaimProtectionAdapter> registration
                    : plugin.getServer().getServicesManager().getRegistrations(ClaimProtectionAdapter.class)) {
                result.add(new Registration(registration.getProvider(), registration.getPlugin().isEnabled()));
            }
            return result;
        }
    }
}
