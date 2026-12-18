package com.festas.ai.bridge;

import com.google.gson.JsonObject;

/** What the live map shows. The implementation is the only code that touches BlueMap classes. */
interface AtlasView {
    /** Shows the document, or remembers it until BlueMap is available. */
    Applied apply(JsonObject document);

    void close();

    /** {@code active} is false while BlueMap is not loaded; {@code maps} counts the maps that now carry the atlas. */
    record Applied(boolean active, int maps) {}
}
