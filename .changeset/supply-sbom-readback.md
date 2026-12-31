---
'@ctr/evidence': minor
---

Add an internal `verifySupplySbomReadback` helper beside `storeSupplySbom` to reconcile ambiguous Syft storage acknowledgments against a trusted identity, expected byte length, and expected SHA-256 digest using a scoped reader.
