package com.festas.ai.bridge;

import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.LeavesDecayEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.ArrayList;
import java.util.List;

public final class FestasAIBridge extends JavaPlugin implements org.bukkit.event.Listener {
    private static final List<OptionalAdapter> OPTIONAL_ADAPTERS = List.of(
            new OptionalAdapter("PlotSquared", "com.festas.ai.bridge.PlotWorldProtection", false),
            new OptionalAdapter("Lands", "com.festas.ai.bridge.LandsClaimProtectionAdapter", true),
            new OptionalAdapter("WorldGuard", "com.festas.ai.bridge.WorldGuardClaimProtectionAdapter", false)
    );

    private BridgeWorker worker;
    private BuildService builds;
    private AtlasService atlas;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        final BridgeConfig config;
        try {
            config = BridgeConfig.load(getConfig());
        } catch (IllegalArgumentException exception) {
            getLogger().severe("Paper AI Bridge disabled: " + exception.getMessage());
            getServer().getPluginManager().disablePlugin(this);
            return;
        }

        registerClaimProtectionAdapters();
        getServer().getPluginManager().registerEvents(this, this);
        ClaimProtectionService claimProtection = new ClaimProtectionService(this, config);
        builds = new BuildService(this, config, claimProtection);
        atlas = new AtlasService(this, config);
        worker = new BridgeWorker(this, config, new SnapshotService(this, config, claimProtection), builds, atlas,
                new WorldService(this, config, claimProtection, builds));
        registerCommand("architect", "Manage guarded architect builds", new BuildAdminCommand(this, builds));
        atlas.start();
        worker.start();
        getLogger().info("Bounded Paper bridge enabled for world '" + config.world() + "'; build.apply="
                + config.buildEnabled() + "; living-details=" + config.livingDetails()
                + "; displace-water=" + config.displaceWater() + "; slice-ceiling=" + config.maxBuildBlocksPerTick()
                + "; atlas=" + config.atlasEnabled() + "; trail=" + config.atlasTrail() + ".");
    }

    @org.bukkit.event.EventHandler(priority = org.bukkit.event.EventPriority.MONITOR, ignoreCancelled = true)
    public void markDepot(org.bukkit.event.block.BlockPlaceEvent event) {
        LiveProtection.markDepot(event);
    }

    // Any change outside build.apply revokes bridge ownership, so replace-own-builds never hits player blocks.
    // The bridge places with setBlockData(physics=false), which fires none of these events.
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnPlace(BlockPlaceEvent event) {
        if (event instanceof BlockMultiPlaceEvent multi) {
            List<Block> blocks = new ArrayList<>();
            for (BlockState state : multi.getReplacedBlockStates()) blocks.add(state.getBlock());
            revoke(blocks);
        }
        revoke(List.of(event.getBlockPlaced()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnBreak(BlockBreakEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnEntityExplode(EntityExplodeEvent event) {
        revoke(event.blockList());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnBlockExplode(BlockExplodeEvent event) {
        revoke(event.blockList());
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnBurn(BlockBurnEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnFade(BlockFadeEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnForm(BlockFormEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnDecay(LeavesDecayEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnFlow(BlockFromToEvent event) {
        revoke(List.of(event.getToBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnEntityChange(EntityChangeBlockEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnBucket(PlayerBucketEmptyEvent event) {
        revoke(List.of(event.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnPistonExtend(BlockPistonExtendEvent event) {
        revokePiston(event.getBlock(), event.getBlocks(), event.getDirection());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void revokeOnPistonRetract(BlockPistonRetractEvent event) {
        revokePiston(event.getBlock(), event.getBlocks(), event.getDirection());
    }

    private void revokePiston(Block piston, List<Block> moved, BlockFace direction) {
        // Conservatively revoke sources, both neighbours along the axis and the piston head position.
        List<Block> affected = new ArrayList<>(moved.size() * 3 + 1);
        affected.add(piston.getRelative(direction));
        for (Block block : moved) {
            affected.add(block);
            affected.add(block.getRelative(direction));
            affected.add(block.getRelative(direction.getOppositeFace()));
        }
        revoke(affected);
    }

    private void revoke(List<Block> blocks) {
        if (builds != null && !blocks.isEmpty()) builds.revokeOwnership(blocks);
    }

    @Override
    public void onDisable() {
        if (worker != null) worker.stop();
        if (atlas != null) atlas.stop();
        if (builds != null) builds.stop();
    }

    private void registerClaimProtectionAdapters() {
        for (OptionalAdapter optionalAdapter : OPTIONAL_ADAPTERS) {
            Plugin protectionPlugin = getServer().getPluginManager().getPlugin(optionalAdapter.pluginName());
            if (protectionPlugin == null || !protectionPlugin.isEnabled()) continue;
            try {
                Class<?> providerClass = Class.forName(
                        optionalAdapter.className(), true, getClass().getClassLoader()
                );
                Object provider = optionalAdapter.hasBridgeArgument()
                        ? providerClass.getConstructor(Plugin.class, Plugin.class).newInstance(this, protectionPlugin)
                        : providerClass.getConstructor(Plugin.class).newInstance(protectionPlugin);
                if (provider instanceof ClaimProtectionAdapter adapter) {
                    getServer().getServicesManager().register(
                            ClaimProtectionAdapter.class, adapter, this, ServicePriority.Normal
                    );
                }
            } catch (ReflectiveOperationException | LinkageError | RuntimeException exception) {
                getLogger().warning("Claim provider unavailable for " + optionalAdapter.pluginName()
                        + "; protection checks will remain unknown.");
            }
        }
    }

    private record OptionalAdapter(String pluginName, String className, boolean hasBridgeArgument) {}
}
