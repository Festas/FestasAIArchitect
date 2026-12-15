package com.festas.ai.bridge;

import org.bukkit.World;

public interface ClaimProtectionAdapter {
    enum Status {
        ALLOWED,
        PROTECTED,
        UNKNOWN
    }

    Status check(World world, int x, int y, int z);

    String revision();
}
