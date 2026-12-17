package com.festas.ai.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.BitSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * Persistent record of block positions the bridge itself placed via build.apply. Positions are stored as
 * one BitSet per chunk (16x16 columns x {@link #HEIGHT} blocks starting at {@link #MIN_Y}). All in-memory
 * operations are cheap and synchronized; disk IO happens only in {@link #initialize} and {@link #flush},
 * which callers run off the main thread.
 */
final class OwnershipLedger {
    static final int MIN_Y = -64;
    static final int HEIGHT = 384;
    static final long DEFAULT_MAX_POSITIONS = 4_000_000L;
    private static final int MAGIC = 0x46414F4C;
    private static final int VERSION = 1;
    private static final int CHUNK_BITS = 16 * 16 * HEIGHT;
    private static final long MAX_FILE_BYTES = 64L * 1024 * 1024;

    private final Path folder;
    private final long maxPositions;
    private final Consumer<String> warn;
    private final Map<String, Map<Long, BitSet>> worlds = new HashMap<>();
    private final Set<String> dirty = new HashSet<>();
    private final Object saveLock = new Object();
    private final AtomicBoolean saveScheduled = new AtomicBoolean();
    private final Map<String, Map<Long, BitSet>> pendingRevocations = new HashMap<>();
    private volatile boolean ready;
    private long total;
    private boolean capLogged;

    OwnershipLedger(Path folder, long maxPositions, Consumer<String> warn) {
        this.folder = folder;
        this.maxPositions = maxPositions;
        this.warn = warn == null ? message -> {} : warn;
    }

    synchronized boolean isOwned(String world, int x, int y, int z) {
        int bit = bit(x, y, z);
        if (bit < 0) return false;
        Map<Long, BitSet> chunks = worlds.get(world);
        if (chunks == null) return false;
        BitSet bits = chunks.get(chunkKey(x, z));
        return bits != null && bits.get(bit);
    }

    /** Marks a position as bridge-owned; returns false if it is out of range or the size cap is reached. */
    synchronized boolean record(String world, int x, int y, int z) {
        return record(world, x, y, z, true);
    }

    private boolean record(String world, int x, int y, int z, boolean live) {
        int bit = bit(x, y, z);
        if (bit < 0) return false;
        if (live && !ready) {
            BitSet revoked = pendingRevocations.getOrDefault(world, Map.of()).get(chunkKey(x, z));
            if (revoked != null) revoked.clear(bit);
        }
        BitSet bits = worlds.computeIfAbsent(world, ignored -> new HashMap<>())
                .computeIfAbsent(chunkKey(x, z), ignored -> new BitSet());
        if (bits.get(bit)) return true;
        if (total >= maxPositions) {
            if (!capLogged) {
                capLogged = true;
                warn.accept("Ownership ledger reached its cap of " + maxPositions
                        + " positions; further bridge-placed blocks are not recorded.");
            }
            return false;
        }
        bits.set(bit);
        total += 1;
        dirty.add(world);
        return true;
    }

    /** Releases ownership in memory; returns true if the position was owned. Cheap enough for event handlers. */
    synchronized boolean remove(String world, int x, int y, int z) {
        return remove(world, x, y, z, true);
    }

    private boolean remove(String world, int x, int y, int z, boolean live) {
        int bit = bit(x, y, z);
        if (bit < 0) return false;
        if (live && !ready) {
            // Remember revocations until persisted ledgers and journal backfill have been merged.
            pendingRevocations.computeIfAbsent(world, ignored -> new HashMap<>())
                    .computeIfAbsent(chunkKey(x, z), ignored -> new BitSet()).set(bit);
        }
        Map<Long, BitSet> chunks = worlds.get(world);
        if (chunks == null) return false;
        long key = chunkKey(x, z);
        BitSet bits = chunks.get(key);
        if (bits == null || !bits.get(bit)) return false;
        bits.clear(bit);
        total -= 1;
        if (bits.isEmpty()) chunks.remove(key);
        dirty.add(world);
        return true;
    }

    private void applyPendingRevocations() {
        for (var world : pendingRevocations.entrySet()) {
            Map<Long, BitSet> chunks = worlds.get(world.getKey());
            if (chunks == null) continue;
            for (var revoked : world.getValue().entrySet()) {
                BitSet bits = chunks.get(revoked.getKey());
                if (bits == null) continue;
                int before = bits.cardinality();
                bits.andNot(revoked.getValue());
                int after = bits.cardinality();
                if (after == before) continue;
                total -= before - after;
                if (bits.isEmpty()) chunks.remove(revoked.getKey());
                dirty.add(world.getKey());
            }
        }
        pendingRevocations.clear();
    }

    synchronized long size() {
        return total;
    }

    /** Coalesces save requests onto the given IO executor. */
    void requestSave(Executor executor) {
        if (!saveScheduled.compareAndSet(false, true)) return;
        try {
            executor.execute(() -> {
                saveScheduled.set(false);
                try {
                    flush();
                } catch (IOException | RuntimeException exception) {
                    warn.accept("Ownership ledger could not be persisted: " + exception.getMessage());
                }
            });
        } catch (RuntimeException rejected) {
            saveScheduled.set(false);
        }
    }

    /** Writes every changed world atomically. Must not be called on the server main thread during play. */
    void flush() throws IOException {
        // Never overwrite ledger files before they were loaded; changes stay dirty until then.
        if (!ready) return;
        synchronized (saveLock) {
            Map<String, Map<Long, long[]>> snapshot = new HashMap<>();
            synchronized (this) {
                for (String world : dirty) {
                    Map<Long, long[]> chunks = new HashMap<>();
                    worlds.getOrDefault(world, Map.of()).forEach((key, bits) -> chunks.put(key, bits.toLongArray()));
                    snapshot.put(world, chunks);
                }
                dirty.clear();
            }
            try {
                for (var entry : snapshot.entrySet()) write(entry.getKey(), entry.getValue());
            } catch (IOException | RuntimeException exception) {
                synchronized (this) { dirty.addAll(snapshot.keySet()); }
                throw exception;
            }
        }
    }

    /**
     * Loads all persisted worlds and, for every journal world without a ledger file, backfills ownership
     * once from non-undone build journals. Runs on the journal IO thread.
     */
    void initialize(BuildJournal journal) throws IOException {
        Set<String> persisted = new HashSet<>();
        if (Files.isDirectory(folder)) {
            try (var files = Files.list(folder)) {
                for (Path file : files.toList()) {
                    String name = file.getFileName().toString();
                    if (!name.endsWith(".bin")) continue;
                    String world = decodeWorld(name.substring(0, name.length() - 4));
                    if (world == null) continue;
                    try {
                        load(world, file);
                        persisted.add(world);
                    } catch (IOException | RuntimeException exception) {
                        warn.accept("Ownership ledger for world '" + world + "' is invalid and was ignored.");
                    }
                }
            }
        }
        if (journal == null) {
            markReady();
            flush();
            return;
        }
        for (String jobId : journal.jobIds()) {
            JsonObject job;
            try {
                job = journal.readJob(jobId);
            } catch (IOException exception) {
                warn.accept("Skipping unreadable build journal " + jobId + " during ownership backfill.");
                continue;
            }
            if (job == null) continue;
            String world = job.get("world").getAsString();
            if (persisted.contains(world)) continue;
            backfill(world, job);
        }
        markReady();
        flush();
    }

    private synchronized void markReady() {
        applyPendingRevocations();
        ready = true;
    }

    /** Applies one journal job: completed/executing jobs mark non-air targets owned, air targets released. */
    synchronized void backfill(String world, JsonObject job) {
        String status = job.get("status").getAsString();
        if (!"completed".equals(status) && !"executing".equals(status)) return;
        dirty.add(world);
        worlds.computeIfAbsent(world, ignored -> new HashMap<>());
        for (JsonElement batch : job.getAsJsonArray("batches")) {
            for (JsonElement element : (JsonArray) batch) {
                JsonObject block = element.getAsJsonObject();
                int x = block.get("x").getAsInt();
                int y = block.get("y").getAsInt();
                int z = block.get("z").getAsInt();
                if (BuildRules.isAir(block.get("after").getAsString())) remove(world, x, y, z, false);
                else record(world, x, y, z, false);
            }
        }
    }

    private void load(String world, Path file) throws IOException {
        if (Files.size(file) > MAX_FILE_BYTES) throw new IOException("Ownership ledger exceeds its size limit");
        Map<Long, BitSet> loaded = new HashMap<>();
        try (InputStream raw = Files.newInputStream(file);
             DataInputStream in = new DataInputStream(new BufferedInputStream(raw))) {
            if (in.readInt() != MAGIC || in.readInt() != VERSION
                    || in.readInt() != MIN_Y || in.readInt() != HEIGHT) {
                throw new IOException("Ownership ledger header is invalid");
            }
            int chunks = in.readInt();
            if (chunks < 0) throw new IOException("Ownership ledger is invalid");
            for (int index = 0; index < chunks; index += 1) {
                long key = in.readLong();
                int words = in.readInt();
                if (words < 0 || words > CHUNK_BITS / 64) throw new IOException("Ownership ledger is invalid");
                long[] data = new long[words];
                for (int word = 0; word < words; word += 1) data[word] = in.readLong();
                BitSet bits = BitSet.valueOf(data);
                if (!bits.isEmpty()) loaded.put(key, bits);
            }
        }
        synchronized (this) {
            Map<Long, BitSet> chunks = worlds.computeIfAbsent(world, ignored -> new HashMap<>());
            for (var entry : loaded.entrySet()) {
                BitSet existing = chunks.get(entry.getKey());
                if (existing == null) {
                    chunks.put(entry.getKey(), entry.getValue());
                    total += entry.getValue().cardinality();
                } else {
                    total -= existing.cardinality();
                    existing.or(entry.getValue());
                    total += existing.cardinality();
                }
            }
        }
    }

    private void write(String world, Map<Long, long[]> chunks) throws IOException {
        Files.createDirectories(folder);
        Path target = folder.resolve(encodeWorld(world) + ".bin");
        Path temporary = Files.createTempFile(folder, "ownership-", ".tmp");
        try {
            try (FileChannel channel = FileChannel.open(temporary, StandardOpenOption.WRITE)) {
                OutputStream raw = Channels.newOutputStream(channel);
                DataOutputStream out = new DataOutputStream(new BufferedOutputStream(raw));
                out.writeInt(MAGIC);
                out.writeInt(VERSION);
                out.writeInt(MIN_Y);
                out.writeInt(HEIGHT);
                List<Map.Entry<Long, long[]>> nonEmpty = chunks.entrySet().stream()
                        .filter(entry -> entry.getValue().length > 0).toList();
                out.writeInt(nonEmpty.size());
                for (var entry : nonEmpty) {
                    out.writeLong(entry.getKey());
                    out.writeInt(entry.getValue().length);
                    for (long word : entry.getValue()) out.writeLong(word);
                }
                out.flush();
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

    private static int bit(int x, int y, int z) {
        int relative = y - MIN_Y;
        if (relative < 0 || relative >= HEIGHT) return -1;
        return (relative << 8) | ((z & 15) << 4) | (x & 15);
    }

    private static long chunkKey(int x, int z) {
        return ((long) (x >> 4) << 32) | ((z >> 4) & 0xFFFFFFFFL);
    }

    static String encodeWorld(String world) {
        if (world.matches("[A-Za-z0-9_-]{1,128}") && !world.startsWith("x-")) return world;
        return "x-" + HexFormat.of().formatHex(world.getBytes(StandardCharsets.UTF_8));
    }

    static String decodeWorld(String encoded) {
        if (encoded.startsWith("x-")) {
            try {
                return new String(HexFormat.of().parseHex(encoded.substring(2)), StandardCharsets.UTF_8);
            } catch (IllegalArgumentException exception) {
                return null;
            }
        }
        return encoded.matches("[A-Za-z0-9_-]{1,128}") ? encoded : null;
    }
}
