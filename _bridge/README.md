# Bundled Python bridge

`compare.py` and `engine.py` are the first-party bridge sources carried from the separate local bridge project at `293c518947696535aaae2455aac74eb173fa2afe`. No PoB2 Lua, DLLs, binaries or game data are bundled here. The optional installer assembles the runtime separately from the pinned upstream source. `P2F_BRIDGE_DIR` can still select another trusted local worker.

The bundled worker now extends that baseline: `skillLinked` checks the actual active skill against the selected socket group. An unlinked engine fallback is not a user skill and its personal damage is excluded. `minion.combinedDPS` is PoB2's minion output, not a player stat or a sum over all summons. Comparisons check the active effect and minion identity; an older external worker does not necessarily implement these fields.
