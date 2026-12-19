package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;

import static com.festas.ai.bridge.ClaimProtectionAdapter.Status;

public final class BuildSafetyTest {
    public static void main(String[] args) throws Exception {
        rotationsAndBoundsIncludeNegativeEdges();
        dynamicBoundsAndPointActions();
        buildVolumeAndAllowlistFailClosed();
        claimsRequireExplicitAllow();
        undoJournalPersistsBeforeAndAfterStatesAndPause();
        blockEntriesNeedNoSchemaVersion();
        ownBuildsAreReplaceableOnlyWhenOwnedAndAllowlisted();
        botChatIsPlainTextOnly();
        furnitureWorkstationsButNoRedstone();
        adaptiveSlicesAndVolumeReadback();
        livingDetailContracts();
    }

    private static void livingDetailContracts() throws Exception {
        JsonObject entry = new JsonObject();
        JsonArray point = new JsonArray();
        point.add(0); point.add(65); point.add(-8);
        entry.add("position", point);
        entry.addProperty("kind", "chronicle");
        entry.addProperty("title", "Am Fluss");
        JsonArray pages = new JsonArray();
        pages.add("Hier lagen einst die Werften.");
        entry.add("pages", pages);
        check(LivingDetail.parse(entry).pages().size() == 1, "plain text chronicle");
        pages.add("/op FestasArchitect");
        rejectDetail(entry);
        entry.remove("pages");
        entry.remove("title");
        entry.addProperty("kind", "resident");
        entry.addProperty("species", "creeper");
        rejectDetail(entry);
        entry.addProperty("species", "sheep");
        check(LivingDetail.parse(entry).value().equals("sheep"), "livestock");
        entry.addProperty("command", "arbitrary");
        rejectDetail(entry);
    }

    private static void rejectDetail(JsonObject input) {
        try {
            LivingDetail.parse(input);
            throw new AssertionError("Unexpected living detail accepted");
        } catch (BuildService.BuildException expected) {
            check(expected.code().equals("DENIED"), "invalid detail denied");
        }
    }

    private static void adaptiveSlicesAndVolumeReadback() {
        check(BuildRules.displacesWater("minecraft:water[level=0]", "minecraft:spruce_planks"), "hull displaces water");
        check(!BuildRules.displacesWater("minecraft:water", "minecraft:air"), "no draining lakes");
        check(!BuildRules.displacesWater("minecraft:lava", "minecraft:stone_bricks"), "never displace lava");
        check(!BuildRules.displacesWater("minecraft:water", "minecraft:rail"), "requires solid hull or pier");
        check(SnapshotService.volumeProbeY(Integer.MIN_VALUE, 207) == 207, "all-air sky slices still probe claims");
        check(SnapshotService.volumeProbeY(54, -64) == 54, "solid columns keep their actual surface");
        check(BuildService.sliceSize(128, 10_000, 15) == 128, "cheap operations use the configured slice");
        check(BuildService.sliceSize(128, 100_000, 15) == 20, "costly operations fit the two millisecond target");
        check(BuildService.sliceSize(128, 100_000, 48) < 20, "high MSPT reduces the slice");
        check(BuildService.sliceSize(128, 3_000_000, 49) == 1, "slow slices always make progress");
    }

    private static void furnitureWorkstationsButNoRedstone() {
        check(BuildService.isSafeSimpleTile("minecraft:crafting_table"), "crafting table is furniture");
        check(BuildService.isSafeSimpleTile("minecraft:anvil"), "anvil is furniture");
        check(!BuildService.isSafeSimpleTile("minecraft:oak_pressure_plate"), "pressure plates stay denied");
        check(!BuildService.isSafeSimpleTile("minecraft:lever"), "levers stay denied");
        check(!BuildService.isSafeSimpleTile("minecraft:composter"), "composter stays denied");
    }

    private static void botChatIsPlainTextOnly() {
        check(SnapshotService.safeChat("Ich baue gerade das Rathaus – schau vorbei!"), "plain German sentence");
        check(!SnapshotService.safeChat("/op Festas"), "commands are refused");
        check(!SnapshotService.safeChat("\u00a7challo"), "colour codes are refused");
        check(!SnapshotService.safeChat("siehe https://x.y"), "links are refused");
        check(!SnapshotService.safeChat(" "), "blank is refused");
        check(!SnapshotService.safeChat("a".repeat(241)), "length is bounded");
    }

    private static void ownBuildsAreReplaceableOnlyWhenOwnedAndAllowlisted() {
        Set<String> replaceable = Set.of("minecraft:grass_block");
        Set<String> allowed = Set.of("minecraft:oak_planks", "minecraft:stone");
        check(BuildRules.mayReplace("minecraft:grass_block[snowy=false]", replaceable, false, allowed),
                "natural terrain stays replaceable without ownership");
        check(!BuildRules.mayReplace("minecraft:oak_planks", replaceable, false, allowed),
                "foreign player blocks are never replaceable");
        check(BuildRules.mayReplace("minecraft:oak_planks", replaceable, true, allowed),
                "bridge-owned allowlisted blocks are replaceable");
        check(BuildRules.mayReplace("minecraft:stone", replaceable, true, allowed),
                "bridge-owned blocks are replaceable regardless of the new target");
        check(!BuildRules.mayReplace("minecraft:diamond_block", replaceable, true, allowed),
                "owned positions holding a non-allowlisted material were changed by someone else");
        check(!BuildRules.mayReplace("minecraft:chest[facing=north]", replaceable, true,
                        Set.of("minecraft:chest")),
                "containers are never replaceable even if owned");
        check(!BuildRules.mayReplace(null, replaceable, true, allowed), "unknown current state fails closed");
    }

    private static void blockEntriesNeedNoSchemaVersion() throws Exception {
        JsonObject block = new JsonObject();
        block.add("position", new JsonArray());
        block.addProperty("state", "minecraft:stone");
        BuildService.requireKeys(block, "position", "state");
        JsonObject request = new JsonObject();
        request.addProperty("schemaVersion", 1);
        try {
            BuildService.requireKeys(request, "schemaVersion");
            throw new AssertionError("top-level requests still require schema version 2");
        } catch (BuildService.BuildException expected) {
            check(expected.getMessage().contains("schema"), "wrong schema version is denied");
        }
    }

    private static void dynamicBoundsAndPointActions() {
        BridgeConfig dynamic = config(true);
        check(dynamic.contains("survival", -700, 64, 900), "live border mode replaces static X/Z");
        check(!dynamic.containsBuildZone("lobby", -700, 64, 900), "live border never changes world");
        check(!dynamic.contains("survival", -700, 128, 900), "configured Y limits remain in force");
        LiveProtection.Bounds bounds = new LiveProtection.Bounds(-1000, 1000, -1000, 1000, -20, 30, 256);
        check(bounds.permits(-1000, 999, -257, -227), "whole edge blocks fit inside the border");
        check(!bounds.permits(-1000, 1000, -257, -227), "partial/outside blocks fail closed");
        check(!bounds.permits(-500, 500, 286, 286), "spawn touching interior of request is protected");
        check(!bounds.permits(-276, -276, -226, -226), "negative spawn edge is protected");
        check(PointAction.safeLine("Markt 12"), "plain sign text allowed");
        for (String line : List.of("/op Bot", "a\nb", "§k", "<red>", "{\"text\":1}", "x".repeat(24))) {
            check(!PointAction.safeLine(line), "unsafe sign text rejected");
        }
        JsonObject request = new JsonObject();
        request.addProperty("material", "minecraft:oak_sign");
        JsonArray lines = new JsonArray();
        for (String line : List.of("Markt", "Haus 1", "Süd", "")) lines.add(line);
        request.add("lines", lines);
        PointAction.parse("inscribe", request, dynamic);
        expectDenied(() -> PointAction.parse("assist", request, dynamic), "assist cannot bypass sign validation");
        lines.remove(3);
        expectDenied(() -> PointAction.parse("inscribe", request, dynamic), "missing fourth line");
        lines.add(123);
        expectDenied(() -> PointAction.parse("inscribe", request, dynamic), "numbers cannot be coerced to sign text");
        request.remove("lines");
        request.addProperty("material", "minecraft:stone");
        PointAction.parse("assist", request, dynamic);
        request.addProperty("material", "minecraft:stone[foo=bar]");
        expectDenied(() -> PointAction.parse("assist", request, dynamic), "assist takes no block state or data");
        request.addProperty("material", "minecraft:dirt");
        expectDenied(() -> PointAction.parse("assist", request, dynamic), "unlisted material");
    }

    private static void expectDenied(Runnable action, String message) {
        try {
            action.run();
        } catch (SnapshotService.SnapshotException expected) {
            return;
        }
        throw new AssertionError(message);
    }

    private static void rotationsAndBoundsIncludeNegativeEdges() {
        check(java.util.Arrays.equals(BuildRules.rotate(2, 1, 90), new long[]{-1, 2}),
                "90-degree rotation is deterministic");
        check(java.util.Arrays.equals(BuildRules.rotate(-2, -1, 270), new long[]{-1, 2}),
                "negative coordinates rotate without truncation");

        BridgeConfig config = config();
        check(BuildRules.withinZone(config, "survival", -16, 0, -16), "inclusive minimum is allowed");
        check(BuildRules.withinZone(config, "survival", 31, 127, 31), "inclusive maximum is allowed");
        check(!BuildRules.withinZone(config, "survival", -17, 0, -16), "outside minimum is rejected");
        check(!BuildRules.withinZone(config, "lobby", 0, 64, 0), "other worlds are rejected");
    }

    private static void buildVolumeAndAllowlistFailClosed() {
        check(BuildRules.volume(List.of(new int[]{-1, 60, -1}, new int[]{0, 60, 0})) == 4,
                "inclusive bounding volume includes negative coordinates");
        Set<String> allowed = Set.of("minecraft:stone", "minecraft:oak_planks");
        check(BuildRules.isAllowedState("minecraft:stone", allowed), "configured safe block is allowed");
        check(!BuildRules.isAllowedState("minecraft:command_block", Set.of("minecraft:command_block")),
                "command blocks cannot be allowlisted");
        check(!BuildRules.isAllowedState("minecraft:tnt", Set.of("minecraft:tnt")), "TNT cannot be allowlisted");
        check(!BuildRules.isAllowedState("minecraft:chest", Set.of("minecraft:chest")),
                "containers cannot be allowlisted");
        check(!BuildRules.isAllowedState("minecraft:water", Set.of("minecraft:water")),
                "water sources are denied");
        check(!BuildRules.isAllowedState("minecraft:oak_slab[waterlogged=true]", Set.of("minecraft:oak_slab")),
                "waterlogged states are denied");
        Set<String> replaceable = BuildRules.normalizeReplaceableMaterials(
                List.of("minecraft:grass_block", "minecraft:short_grass"));
        check(BuildRules.isReplaceable("minecraft:grass_block[snowy=false]", replaceable),
                "configured natural terrain is replaceable regardless of block state");
        check(!BuildRules.isReplaceable("minecraft:oak_planks", replaceable),
                "player-style blocks are not replaceable");
        check(BuildRules.isAir("minecraft:cave_air"), "cave air counts as air");
        check(BuildRules.isMechanical("minecraft:lever") && BuildRules.isMechanical("minecraft:oak_button"),
                "redstone controls are always denied");
        check(!BuildRules.isMechanical("minecraft:spruce_stairs") && !BuildRules.isMechanical("minecraft:oak_fence"),
                "decorative stairs and fences are placeable");
        expectFailure(() -> BuildRules.normalizeReplaceableMaterials(List.of("minecraft:chest")),
                "containers can never be replaceable");
        expectFailure(() -> BuildRules.normalizeAllowedMaterials(List.of("minecraft:lava")),
                "dangerous configured materials must fail plugin startup");
    }

    private static void claimsRequireExplicitAllow() {
        check(BuildRules.claimAllowed(Status.ALLOWED), "allowed claims pass");
        check(!BuildRules.claimAllowed(Status.UNKNOWN), "unknown claims fail closed");
        check(!BuildRules.claimAllowed(Status.PROTECTED), "protected claims fail closed");
        check(!BuildRules.allClaimsAllowed(List.of(Status.ALLOWED, Status.UNKNOWN)),
                "one unknown claim rejects the whole batch before placement");
        check(!BuildRules.allClaimsAllowed(List.of(Status.ALLOWED, Status.PROTECTED)),
                "one protected claim rejects the whole batch");
        check(BuildRules.undoDecision("minecraft:air", "minecraft:air", "minecraft:stone")
                        == BuildRules.UndoDecision.SKIP,
                "restarting undo skips a block already restored to its exact pre-build state");
        check(BuildRules.undoDecision("minecraft:stone", "minecraft:air", "minecraft:stone")
                        == BuildRules.UndoDecision.RESTORE,
                "undo restores only the exact recorded pre-build state");
        check(BuildRules.undoDecision("minecraft:dirt", "minecraft:air", "minecraft:stone")
                        == BuildRules.UndoDecision.CONFLICT,
                "undo stops on a conflicting world state");
    }

    private static void undoJournalPersistsBeforeAndAfterStatesAndPause() throws Exception {
        Path folder = Files.createTempDirectory("festas-build-journal-");
        try {
            BuildJournal journal = new BuildJournal(folder);
            check(!journal.readPaused(), "missing pause state defaults to unpaused");
            journal.writePaused(true);
            check(journal.readPaused(), "pause state persists");
            journal.writePaused(false);
            check(!journal.readPaused(), "resume state persists");

            String jobId = "123e4567-e89b-42d3-a456-426614174000";
            String planHash = "a".repeat(64);
            journal.createJob(jobId, planHash, "survival");
            JsonArray batch = new JsonArray();
            JsonObject block = new JsonObject();
            block.addProperty("x", -1);
            block.addProperty("y", 64);
            block.addProperty("z", 2);
            block.addProperty("before", "minecraft:air");
            block.addProperty("after", "minecraft:stone");
            batch.add(block);
            journal.appendBatch(jobId, planHash, batch);

            JsonObject recorded = journal.readJob(jobId);
            JsonObject stored = recorded.getAsJsonArray("batches").get(0).getAsJsonArray().get(0).getAsJsonObject();
            check("minecraft:air".equals(stored.get("before").getAsString()),
                    "the exact pre-build state is durable before placement");
            check("minecraft:stone".equals(stored.get("after").getAsString()),
                    "the intended state is durable for restart reconciliation");
            journal.completeJob(jobId, planHash, 1, 0, "claims-v2-test");
            check("completed".equals(journal.readJob(jobId).get("status").getAsString()),
                    "completion is durable");
            journal.markUndone(jobId, planHash);
            check("undone".equals(journal.readJob(jobId).get("status").getAsString()),
                    "undo completion is durable");
        } finally {
            try (var paths = Files.walk(folder)) {
                paths.sorted(java.util.Comparator.reverseOrder()).forEach(path -> {
                    try {
                        Files.deleteIfExists(path);
                    } catch (java.io.IOException exception) {
                        throw new java.io.UncheckedIOException(exception);
                    }
                });
            }
        }
    }

    private static BridgeConfig config() {
        return config(false);
    }

    private static BridgeConfig config(boolean live) {
        return new BridgeConfig("127.0.0.1", 6379, "", "", false, 0, "festas:ai", "test",
                "survival", live, 256, -16, 31, 0, 127, -16, 31, 16, 2, 65_536, 1, 5_000, 30, 18.0,
                false, null, false, 262_144, 64, 300_000, List.of("minecraft:stone", "minecraft:oak_sign"),
                List.of("minecraft:grass_block", "minecraft:short_grass"), true, false, false, false, false, 6,
                new BridgeZone("survival", -16, 31, 0, 127, -16, 31), false, false);
    }

    private static void expectFailure(Runnable action, String message) {
        try {
            action.run();
        } catch (IllegalArgumentException expected) {
            return;
        }
        throw new AssertionError(message);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
