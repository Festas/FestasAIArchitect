package com.festas.ai.bridge;

import java.util.Base64;

/** Plain-main test (see build.gradle.kts stampDataTest): the decoder must agree with packages/shared encodeStamp. */
public final class StampDataTest {
    private StampDataTest() {}

    public static void main(String[] args) {
        // Produced by the TypeScript encodeStamp for (10,64,-3) stone, (11,64,-3) planks, (10,66,-2) stone.
        StampData data = StampData.decode(10, 64, -3, 2, 3, "AAAAAAAAAAABAAAAAAABAAAAAgABAAAA");
        check(data.count() == 3, "count");
        check(data.x(0) == 10 && data.y(0) == 64 && data.z(0) == -3 && data.paletteIndex(0) == 0, "record 0");
        check(data.x(1) == 11 && data.y(1) == 64 && data.z(1) == -3 && data.paletteIndex(1) == 1, "record 1");
        check(data.x(2) == 10 && data.y(2) == 66 && data.z(2) == -2 && data.paletteIndex(2) == 0, "record 2");
        check(data.minX() == 10 && data.maxX() == 11 && data.maxY() == 66 && data.maxZ() == -2, "bounding box");

        rejects(() -> StampData.decode(10, 64, -3, 1, 3, "AAAAAAAAAAABAAAAAAABAAAAAgABAAAA"), "palette index beyond the palette");
        rejects(() -> StampData.decode(10, 64, -3, 2, 4, "AAAAAAAAAAABAAAAAAABAAAAAgABAAAA"), "count that disagrees with the data");
        rejects(() -> StampData.decode(10, 64, -3, 2, 0, ""), "empty stamp");
        rejects(() -> StampData.decode(10, 64, -3, 2, StampData.MAX_BLOCKS + 1, "AAAA"), "too many blocks");
        rejects(() -> StampData.decode(10, 64, -3, 0, 3, "AAAAAAAAAAABAAAAAAABAAAAAgABAAAA"), "empty palette");
        rejects(() -> StampData.decode(10, 64, -3, 2, 3, "AAAAAAAAAAABAAAAAAABAAAAAgABAA!A"), "invalid base64");
        rejects(() -> StampData.decode(Integer.MAX_VALUE, 64, -3, 2, 3, "AAAAAAAAAAABAAAAAAABAAAAAgABAAAA"),
                "coordinates that overflow the int range");

        // Full-size stamps decode without surprises: 120000 records of zeros.
        byte[] zeros = new byte[StampData.MAX_BLOCKS * 8];
        StampData big = StampData.decode(-30_000_000, -64, 29_999_000, 1, StampData.MAX_BLOCKS,
                Base64.getEncoder().encodeToString(zeros));
        check(big.count() == StampData.MAX_BLOCKS && big.x(StampData.MAX_BLOCKS - 1) == -30_000_000, "maximum stamp");
        System.out.println("StampDataTest passed");
    }

    private static void rejects(Runnable action, String what) {
        try {
            action.run();
        } catch (IllegalArgumentException expected) {
            return;
        }
        throw new AssertionError("Stamp decoder accepted " + what);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
