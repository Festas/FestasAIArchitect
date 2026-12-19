package com.festas.ai.bridge;

import java.util.Base64;

/**
 * Compact body of a {@code build.stamp} request: base64 of 8-byte little-endian records
 * (dx, dy, dz, palette index; all unsigned 16-bit) relative to {@code min}. Record order is the apply order.
 * Pure Java so the decoder is unit-tested without a server.
 */
final class StampData {
    static final int MAX_BLOCKS = 120_000;
    static final int MAX_PALETTE = 4_096;
    private static final int RECORD = 8;

    private final byte[] records;
    private final int minX;
    private final int minY;
    private final int minZ;
    private final int count;
    private final int maxX;
    private final int maxY;
    private final int maxZ;

    private StampData(byte[] records, int minX, int minY, int minZ, int count, int maxX, int maxY, int maxZ) {
        this.records = records;
        this.minX = minX;
        this.minY = minY;
        this.minZ = minZ;
        this.count = count;
        this.maxX = maxX;
        this.maxY = maxY;
        this.maxZ = maxZ;
    }

    static StampData decode(int minX, int minY, int minZ, int paletteSize, int count, String base64) {
        if (count < 1 || count > MAX_BLOCKS) throw new IllegalArgumentException("Stamp block count is out of range");
        if (paletteSize < 1 || paletteSize > MAX_PALETTE) {
            throw new IllegalArgumentException("Stamp palette size is out of range");
        }
        int expectedLength = (int) (((long) count * RECORD + 2) / 3) * 4;
        if (base64 == null || base64.length() != expectedLength) {
            throw new IllegalArgumentException("Stamp data does not match its block count");
        }
        byte[] records;
        try {
            records = Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException exception) {
            throw new IllegalArgumentException("Stamp data is not valid base64");
        }
        if (records.length != count * RECORD) throw new IllegalArgumentException("Stamp data does not match its block count");
        int spanX = 0;
        int spanY = 0;
        int spanZ = 0;
        for (int n = 0; n < count; n++) {
            int offset = n * RECORD;
            if (u16(records, offset + 6) >= paletteSize) {
                throw new IllegalArgumentException("Stamp palette index is out of range");
            }
            spanX = Math.max(spanX, u16(records, offset));
            spanY = Math.max(spanY, u16(records, offset + 2));
            spanZ = Math.max(spanZ, u16(records, offset + 4));
        }
        long maxX = (long) minX + spanX;
        long maxY = (long) minY + spanY;
        long maxZ = (long) minZ + spanZ;
        if (maxX > Integer.MAX_VALUE || maxY > Integer.MAX_VALUE || maxZ > Integer.MAX_VALUE) {
            throw new IllegalArgumentException("Stamp coordinates overflow the world coordinate range");
        }
        return new StampData(records, minX, minY, minZ, count, (int) maxX, (int) maxY, (int) maxZ);
    }

    int count() {
        return count;
    }

    int x(int n) {
        return minX + u16(records, n * RECORD);
    }

    int y(int n) {
        return minY + u16(records, n * RECORD + 2);
    }

    int z(int n) {
        return minZ + u16(records, n * RECORD + 4);
    }

    int paletteIndex(int n) {
        return u16(records, n * RECORD + 6);
    }

    int minX() {
        return minX;
    }

    int minY() {
        return minY;
    }

    int minZ() {
        return minZ;
    }

    int maxX() {
        return maxX;
    }

    int maxY() {
        return maxY;
    }

    int maxZ() {
        return maxZ;
    }

    private static int u16(byte[] data, int offset) {
        return (data[offset] & 0xff) | (data[offset + 1] & 0xff) << 8;
    }
}
