# Posted fingerprint receipt inventory stability

`projectPostedFingerprintHistory` captures the observation array's initial extent and the row at each index before reading any receipt fields. While it copies each row's fields once, it checks that the array still has that extent and the same own row values at every index. A shrink, growth, hole or replacement during capture blocks the projection as invalid; a throwing field or membership read also blocks it. This prevents a changing array from hiding a later ambiguous or conflicting receipt and producing partial history.

A stable complete batch remains eligible for projection. Identical replayed receipt IDs still deduplicate, receipt identities remain opaque, and only confirmed inline observations contribute fingerprints. Frozen arrays are one supported stable input shape.

Completeness remains an assumption supplied by the caller. The projection does not authorize or fetch receipts, establish that an inventory covers all relevant history, persist anything, or perform writes. A caller must authorize the source and guarantee full relevant coverage before using the projected history with the planner.
