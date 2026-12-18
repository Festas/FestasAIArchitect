package com.festas.ai.bridge;

/** A rejected atlas request. The code is one of the codes the atlas result schema allows. */
final class AtlasException extends Exception {
    private final String code;

    AtlasException(String code, String message) {
        super(message);
        this.code = code;
    }

    String code() {
        return code;
    }
}
