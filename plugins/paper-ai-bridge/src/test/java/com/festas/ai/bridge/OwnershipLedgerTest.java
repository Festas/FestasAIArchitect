package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

public final class OwnershipLedgerTest {
    private static final String PLAN = "b".repeat(64);

    public static void main(String[] args) throws Exception {
        recordRemoveAndBounds();
        persistsAndReloads();
        capStopsRecording();
        backfillsOnceFromJournals();
        externalChangesRevokeOwnership();
    }

    private static void externalChangesRevokeOwnership() throws Exception {
        Path folder = Files.createTempDirectory("festas-ownership-revoke-");
        try {
            OwnershipLedger ledger = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            ledger.initialize(null);
            ledger.record("survival", 3, 64, 3);
            ledger.flush();
            check(ledger.remove("survival", 3, 64, 3), "revoking an owned position reports a change");
            check(!ledger.remove("survival", 3, 64, 3) && !ledger.remove("lobby", 3, 64, 3),
                    "revoking unowned positions is a cheap no-op");
            ledger.flush();
            OwnershipLedger reloaded = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            reloaded.initialize(null);
            check(!reloaded.isOwned("survival", 3, 64, 3), "revocation is persisted");

            reloaded.record("survival", 4, 64, 4);
            reloaded.record("survival", 5, 64, 5);
            reloaded.flush();
            OwnershipLedger starting = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            check(!starting.remove("survival", 4, 64, 4), "nothing is owned before the ledger is loaded");
            starting.remove("survival", 5, 64, 5);
            check(starting.record("survival", 5, 64, 5), "a later bridge placement supersedes the revocation");
            starting.initialize(null);
            check(!starting.isOwned("survival", 4, 64, 4), "revocations during startup survive the file merge");
            check(starting.isOwned("survival", 5, 64, 5), "re-placed blocks stay owned");
            check(starting.size() == 1, "size reflects startup revocations");
        } finally {
            delete(folder);
        }
    }

    private static void recordRemoveAndBounds() {
        OwnershipLedger ledger = new OwnershipLedger(Path.of("unused"), 100, null);
        check(ledger.record("survival", -1, -64, -17), "negative coordinates at min height are recorded");
        check(ledger.isOwned("survival", -1, -64, -17), "recorded position is owned");
        check(!ledger.isOwned("survival", 15, -64, -17), "neighbouring chunk column is not owned");
        check(!ledger.isOwned("lobby", -1, -64, -17), "ownership is per world");
        check(!ledger.record("survival", 0, 320, 0) && !ledger.record("survival", 0, -65, 0),
                "positions outside the supported height span are not recorded");
        ledger.record("survival", -1, -64, -17);
        check(ledger.size() == 1, "re-recording is idempotent");
        ledger.remove("survival", -1, -64, -17);
        check(!ledger.isOwned("survival", -1, -64, -17) && ledger.size() == 0, "removal releases ownership");
    }

    private static void persistsAndReloads() throws Exception {
        Path folder = Files.createTempDirectory("festas-ownership-");
        try {
            OwnershipLedger ledger = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            ledger.initialize(null);
            ledger.record("survival", 29_999_000, 319, -29_999_000);
            ledger.record("survival", 5, 70, 5);
            ledger.record("world nether", 1, 2, 3);
            ledger.remove("survival", 5, 70, 5);
            ledger.flush();
            check(Files.exists(folder.resolve("ownership/survival.bin")), "world ledger is written");

            OwnershipLedger reloaded = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            reloaded.initialize(null);
            check(reloaded.isOwned("survival", 29_999_000, 319, -29_999_000), "far positions survive reload");
            check(!reloaded.isOwned("survival", 5, 70, 5), "removed positions stay released");
            check(reloaded.isOwned("world nether", 1, 2, 3), "unsafe world names are encoded");
            check(reloaded.size() == 2, "reloaded size matches");
            try (var files = Files.list(folder.resolve("ownership"))) {
                check(files.noneMatch(path -> path.toString().endsWith(".tmp")), "no temp files remain");
            }
        } finally {
            delete(folder);
        }
    }

    private static void capStopsRecording() {
        List<String> warnings = new ArrayList<>();
        OwnershipLedger ledger = new OwnershipLedger(Path.of("unused"), 2, warnings::add);
        check(ledger.record("survival", 0, 0, 0) && ledger.record("survival", 1, 0, 0), "below cap records");
        check(!ledger.record("survival", 2, 0, 0) && !ledger.record("survival", 3, 0, 0), "cap stops recording");
        check(warnings.size() == 1, "cap is logged once");
        ledger.remove("survival", 0, 0, 0);
        check(ledger.record("survival", 2, 0, 0), "freed capacity can be reused");
    }

    private static void backfillsOnceFromJournals() throws Exception {
        Path folder = Files.createTempDirectory("festas-ownership-backfill-");
        try {
            BuildJournal journal = new BuildJournal(folder);
            String completed = "123e4567-e89b-42d3-a456-426614174001";
            journal.createJob(completed, PLAN, "survival");
            journal.appendBatch(completed, PLAN, batch(block(1, 64, 1, "minecraft:stone"),
                    block(2, 64, 1, "minecraft:oak_planks")));
            journal.completeJob(completed, PLAN, 2, 0, "rev");
            String demolition = "123e4567-e89b-42d3-a456-426614174002";
            journal.createJob(demolition, PLAN, "survival");
            journal.appendBatch(demolition, PLAN, batch(block(2, 64, 1, "minecraft:air")));
            String undone = "123e4567-e89b-42d3-a456-426614174003";
            journal.createJob(undone, PLAN, "survival");
            journal.appendBatch(undone, PLAN, batch(block(9, 64, 9, "minecraft:stone")));
            journal.markUndone(undone, PLAN);
            Files.setLastModifiedTime(folder.resolve("undo-" + completed + ".jsonl"),
                    java.nio.file.attribute.FileTime.fromMillis(1_000_000));
            Files.setLastModifiedTime(folder.resolve("undo-" + demolition + ".jsonl"),
                    java.nio.file.attribute.FileTime.fromMillis(2_000_000));

            OwnershipLedger ledger = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            ledger.initialize(journal);
            check(ledger.isOwned("survival", 1, 64, 1), "completed journal positions are backfilled");
            check(!ledger.isOwned("survival", 2, 64, 1), "later demolition releases ownership");
            check(!ledger.isOwned("survival", 9, 64, 9), "undone jobs are not owned");
            check(Files.exists(folder.resolve("ownership/survival.bin")), "backfill is persisted");

            ledger.remove("survival", 1, 64, 1);
            ledger.flush();
            OwnershipLedger again = new OwnershipLedger(folder.resolve("ownership"), 100, null);
            again.initialize(journal);
            check(!again.isOwned("survival", 1, 64, 1), "existing ledger file prevents a second backfill");
        } finally {
            delete(folder);
        }
    }

    private static JsonArray batch(JsonObject... blocks) {
        JsonArray batch = new JsonArray();
        for (JsonObject block : blocks) batch.add(block);
        return batch;
    }

    private static JsonObject block(int x, int y, int z, String after) {
        JsonObject block = new JsonObject();
        block.addProperty("x", x);
        block.addProperty("y", y);
        block.addProperty("z", z);
        block.addProperty("before", "minecraft:grass_block");
        block.addProperty("after", after);
        return block;
    }

    private static void delete(Path folder) throws Exception {
        try (var paths = Files.walk(folder)) {
            for (Path path : paths.sorted(java.util.Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
        }
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
