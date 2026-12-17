package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

final class BuildJournal {
    private static final long MAX_JOURNAL_BYTES = 32L * 1024 * 1024;
    private static final long MAX_AUDIT_BYTES = 1024L * 1024;
    private final Path folder;

    BuildJournal(Path folder) {
        this.folder = folder;
    }

    synchronized boolean readPaused() {
        Path path = folder.resolve("build-pause.json");
        if (!Files.exists(path)) return false;
        try {
            JsonObject state = JsonParser.parseString(Files.readString(path, StandardCharsets.UTF_8)).getAsJsonObject();
            if (state.get("schemaVersion").getAsInt() != 1 || !state.has("paused")) return true;
            return state.get("paused").getAsBoolean();
        } catch (RuntimeException | IOException exception) {
            return true;
        }
    }

    synchronized void writePaused(boolean paused) throws IOException {
        JsonObject state = new JsonObject();
        state.addProperty("schemaVersion", 1);
        state.addProperty("paused", paused);
        atomicWrite(folder.resolve("build-pause.json"), state.toString());
    }

    synchronized JsonObject createJob(String jobId, String planHash, String world) throws IOException {
        Path path = jobPath(jobId);
        if (Files.exists(path)) return readManifest(jobId);
        JsonObject job = new JsonObject();
        job.addProperty("schemaVersion", 1);
        job.addProperty("jobId", jobId);
        job.addProperty("planHash", planHash);
        job.addProperty("world", world);
        job.addProperty("status", "executing");
        atomicWrite(path, job.toString());
        return job;
    }

    synchronized JsonObject readJob(String jobId) throws IOException {
        JsonObject job = readManifest(jobId);
        if (job == null) return null;
        JsonArray batches = new JsonArray();
        Path journal = journalPath(jobId);
        if (Files.exists(journal)) {
            if (Files.size(journal) > MAX_JOURNAL_BYTES) throw new IOException("Build journal exceeds its size limit");
            try {
                String contents = Files.readString(journal, StandardCharsets.UTF_8);
                int completeBytes = contents.lastIndexOf('\n') + 1;
                for (String line : contents.substring(0, completeBytes).split("\\R")) {
                    if (!line.isBlank()) batches.add(JsonParser.parseString(line).getAsJsonArray());
                }
            } catch (RuntimeException exception) {
                throw new IOException("Build journal is invalid", exception);
            }
        }
        job.add("batches", batches);
        return job;
    }

    synchronized void appendBatch(String jobId, String planHash, JsonArray blocks) throws IOException {
        JsonObject job = requiredManifest(jobId, planHash);
        if (!"executing".equals(job.get("status").getAsString())) throw new IOException("Build journal is not active");
        Files.createDirectories(folder);
        Path path = journalPath(jobId);
        long start = Files.exists(path) ? Files.size(path) : 0L;
        byte[] bytes = (blocks.toString() + System.lineSeparator()).getBytes(StandardCharsets.UTF_8);
        if (start + bytes.length > MAX_JOURNAL_BYTES) throw new IOException("Build journal exceeds its size limit");
        try (FileChannel channel = FileChannel.open(
                path, StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.APPEND
        )) {
            ByteBuffer buffer = ByteBuffer.wrap(bytes);
            while (buffer.hasRemaining()) channel.write(buffer);
            channel.force(true);
        } catch (IOException exception) {
            if (Files.exists(path)) {
                try (FileChannel channel = FileChannel.open(path, StandardOpenOption.WRITE)) {
                    channel.truncate(start);
                    channel.force(true);
                }
            }
            throw exception;
        }
    }

    synchronized void completeJob(
            String jobId, String planHash, int applied, int skipped, String revision
    ) throws IOException {
        JsonObject job = requiredManifest(jobId, planHash);
        job.addProperty("status", "completed");
        job.addProperty("appliedBlocks", applied);
        job.addProperty("skippedBlocks", skipped);
        job.addProperty("snapshotRevision", revision);
        atomicWrite(jobPath(jobId), job.toString());
    }

    synchronized void markUndone(String jobId, String planHash) throws IOException {
        JsonObject job = requiredManifest(jobId, planHash);
        job.addProperty("status", "undone");
        atomicWrite(jobPath(jobId), job.toString());
    }

    synchronized void audit(String operation, String jobId, String planHash, int count, String revision)
            throws IOException {
        Files.createDirectories(folder);
        Path audit = folder.resolve("build-audit.log");
        if (Files.exists(audit) && Files.size(audit) >= MAX_AUDIT_BYTES) {
            Files.move(audit, folder.resolve("build-audit.log.1"), StandardCopyOption.REPLACE_EXISTING);
        }
        String entry = Instant.now() + " " + operation + " job=" + jobId + " plan=" + planHash
                + " blocks=" + count + " revision=" + revision + System.lineSeparator();
        try (FileChannel channel = FileChannel.open(
                audit, StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.APPEND
        )) {
            ByteBuffer buffer = ByteBuffer.wrap(entry.getBytes(StandardCharsets.UTF_8));
            while (buffer.hasRemaining()) channel.write(buffer);
            channel.force(true);
        }
    }

    /** Job IDs with a manifest, oldest journal activity first so later jobs win when positions overlap. */
    synchronized List<String> jobIds() throws IOException {
        if (!Files.isDirectory(folder)) return List.of();
        List<String> ids = new ArrayList<>();
        try (var files = Files.list(folder)) {
            for (Path file : files.toList()) {
                String name = file.getFileName().toString();
                if (!name.startsWith("undo-") || !name.endsWith(".json")) continue;
                String id = name.substring("undo-".length(), name.length() - ".json".length());
                try {
                    if (UUID.fromString(id).toString().equals(id)) ids.add(id);
                } catch (IllegalArgumentException ignored) {
                    // Not a journal manifest.
                }
            }
        }
        java.util.Map<String, Long> activity = new java.util.HashMap<>();
        for (String id : ids) {
            Path journal = journalPath(id);
            Path source = Files.exists(journal) ? journal : jobPath(id);
            activity.put(id, Files.getLastModifiedTime(source).toMillis());
        }
        ids.sort(java.util.Comparator.comparing((String id) -> activity.get(id)).thenComparing(id -> id));
        return ids;
    }

    static List<JsonArray> batches(JsonObject job) {
        List<JsonArray> batches = new ArrayList<>();
        for (var element : job.getAsJsonArray("batches")) batches.add(element.getAsJsonArray());
        return batches;
    }

    private JsonObject requiredManifest(String jobId, String planHash) throws IOException {
        JsonObject job = readManifest(jobId);
        if (job == null || !job.get("planHash").getAsString().equals(planHash)) {
            throw new IOException("Build journal identity does not match");
        }
        return job;
    }

    private JsonObject readManifest(String jobId) throws IOException {
        Path path = jobPath(jobId);
        if (!Files.exists(path)) return null;
        if (Files.size(path) > 16_384) throw new IOException("Build journal manifest exceeds its size limit");
        try {
            JsonObject job = JsonParser.parseString(Files.readString(path, StandardCharsets.UTF_8)).getAsJsonObject();
            if (job.get("schemaVersion").getAsInt() != 1 || !job.get("jobId").getAsString().equals(jobId)
                    || !job.has("world") || job.get("world").getAsString().isBlank()
                    || !job.has("planHash") || !job.get("planHash").getAsString().matches("[a-f0-9]{64}")
                    || !job.has("status") || !List.of("executing", "completed", "undone").contains(
                    job.get("status").getAsString())) {
                throw new IOException("Build journal is invalid");
            }
            return job;
        } catch (RuntimeException exception) {
            throw new IOException("Build journal is invalid", exception);
        }
    }

    private Path jobPath(String jobId) {
        UUID.fromString(jobId);
        return folder.resolve("undo-" + jobId + ".json");
    }

    private Path journalPath(String jobId) {
        UUID.fromString(jobId);
        return folder.resolve("undo-" + jobId + ".jsonl");
    }

    private void atomicWrite(Path target, String contents) throws IOException {
        Files.createDirectories(folder);
        byte[] bytes = contents.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_JOURNAL_BYTES) throw new IOException("Build journal exceeds its size limit");
        Path temporary = Files.createTempFile(folder, "build-", ".tmp");
        try {
            try (FileChannel channel = FileChannel.open(temporary, StandardOpenOption.WRITE)) {
                ByteBuffer buffer = ByteBuffer.wrap(bytes);
                while (buffer.hasRemaining()) channel.write(buffer);
                channel.force(true);
            }
            try {
                Files.move(temporary, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException exception) {
                Files.move(temporary, target, StandardCopyOption.REPLACE_EXISTING);
            }
        } finally {
            Files.deleteIfExists(temporary);
        }
    }
}
