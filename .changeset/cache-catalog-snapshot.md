---
'@ctr/evidence': patch
---

Snapshot `trustedToolIds` once into a bounded dense local array of primitive strings in `createToolCacheReport` before validating uniqueness and syntax and querying `store.metrics`. Reject sparse holes, inherited entries, non-primitives, duplicates, and malformed IDs before lookup or sink delivery while keeping catalog order, null hit rates for unused tools, byte accounting, and public report fields unchanged.
