package com.festas.ai.bridge;

import io.papermc.paper.command.brigadier.BasicCommand;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import org.bukkit.command.CommandSender;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.UUID;

final class BuildAdminCommand implements BasicCommand {
    private final JavaPlugin plugin;
    private final BuildService builds;

    BuildAdminCommand(JavaPlugin plugin, BuildService builds) {
        this.plugin = plugin;
        this.builds = builds;
    }

    @Override
    public void execute(CommandSourceStack source, String[] args) {
        CommandSender sender = source.getSender();
        if (!sender.hasPermission("festas.architect.admin")) {
            sender.sendMessage("You do not have permission to manage architect builds.");
            return;
        }
        if (args.length == 1 && "pause".equalsIgnoreCase(args[0])) {
            setPause(sender, true);
            return;
        }
        if (args.length == 1 && "resume".equalsIgnoreCase(args[0])) {
            setPause(sender, false);
            return;
        }
        if (args.length == 1 && "status".equalsIgnoreCase(args[0])) {
            sender.sendMessage(builds.status());
            return;
        }
        if (args.length == 2 && "undo".equalsIgnoreCase(args[0])) {
            String jobId;
            try {
                jobId = UUID.fromString(args[1]).toString();
            } catch (IllegalArgumentException exception) {
                sender.sendMessage("Usage: /architect undo <jobId>");
                return;
            }
            sender.sendMessage("Undo started for build job " + jobId + ".");
            builds.undoFromCommand(jobId).whenComplete((result, error) ->
                    plugin.getServer().getScheduler().runTask(plugin, () -> {
                        if (error != null) {
                            sender.sendMessage("Build undo failed; the journal and world were left fail-closed.");
                        } else {
                            sender.sendMessage("Build undo completed for job " + jobId + ".");
                        }
                    }));
            return;
        }
        sender.sendMessage("Usage: /architect pause|resume|status|undo <jobId>");
    }

    private void setPause(CommandSender sender, boolean paused) {
        sender.sendMessage(paused ? "Persisting architect bridge pause." : "Persisting architect bridge resume.");
        builds.setPaused(paused).whenComplete((ignored, error) ->
                plugin.getServer().getScheduler().runTask(plugin, () -> {
                    if (error != null) {
                        sender.sendMessage("Could not persist bridge pause state; bridge remains paused.");
                    } else {
                        sender.sendMessage("Architect build bridge is " + (paused ? "paused." : "resumed."));
                    }
                }));
    }
}
