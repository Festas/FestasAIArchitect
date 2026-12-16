package com.festas.ai.bridge;

import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.UUID;

final class BuildAdminCommand implements CommandExecutor {
    private final JavaPlugin plugin;
    private final BuildService builds;

    BuildAdminCommand(JavaPlugin plugin, BuildService builds) {
        this.plugin = plugin;
        this.builds = builds;
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!sender.hasPermission("festas.architect.admin")) {
            sender.sendMessage("You do not have permission to manage architect builds.");
            return true;
        }
        if (args.length == 1 && "pause".equalsIgnoreCase(args[0])) {
            setPause(sender, true);
            return true;
        }
        if (args.length == 1 && "resume".equalsIgnoreCase(args[0])) {
            setPause(sender, false);
            return true;
        }
        if (args.length == 1 && "status".equalsIgnoreCase(args[0])) {
            sender.sendMessage(builds.status());
            return true;
        }
        if (args.length == 2 && "undo".equalsIgnoreCase(args[0])) {
            String jobId;
            try {
                jobId = UUID.fromString(args[1]).toString();
            } catch (IllegalArgumentException exception) {
                sender.sendMessage("Usage: /architect undo <jobId>");
                return true;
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
            return true;
        }
        sender.sendMessage("Usage: /architect pause|resume|status|undo <jobId>");
        return true;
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
