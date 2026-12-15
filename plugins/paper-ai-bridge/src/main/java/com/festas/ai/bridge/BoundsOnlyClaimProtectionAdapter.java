package com.festas.ai.bridge;

import org.bukkit.World;

final class BoundsOnlyClaimProtectionAdapter implements ClaimProtectionAdapter {
    @Override
    public Status check(World world, int x, int y, int z) {
        return Status.ALLOWED;
    }

    @Override
    public String revision() {
        return "bounds-only-v1";
    }
}
