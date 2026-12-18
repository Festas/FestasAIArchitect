package com.festas.ai.bridge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Optional;

/**
 * Keeps the last accepted atlas on disk, because BlueMap holds API markers in memory only and
 * forgets them on every restart or reload.
 */
final class AtlasStore {
    private static final long MAX_BYTES = 1_048_576L;
    private final Path file;

    AtlasStore(Path file) {
        this.file = file;
    }

    /** Writes through a temporary file so a crash leaves either the old or the new document, never half of one. */
    synchronized void save(JsonObject document) throws IOException {
        Path temporary = file.resolveSibling(file.getFileName() + ".tmp");
        Files.createDirectories(file.toAbsolutePath().getParent());
        Files.writeString(temporary, document.toString(), StandardCharsets.UTF_8);
        try {
            Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (AtomicMoveNotSupportedException exception) {
            Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING);
        }
    }

    /** The stored document, or empty when there is none or it no longer passes validation. */
    synchronized Optional<JsonObject> load() {
        try {
            if (!Files.isRegularFile(file) || Files.size(file) > MAX_BYTES) return Optional.empty();
            JsonObject document = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
            AtlasDocument.validate(document, false);
            return Optional.of(document);
        } catch (IOException | RuntimeException | AtlasException exception) {
            return Optional.empty();
        }
    }
}
