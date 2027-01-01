---
'@ctr/review': patch
---

Validate the nested v1 `requirements` section in `consumeSharedPrContext` on
artifact readback using the same binding and structural checks applied on first
creation. Rehashed artifacts with mismatched nested identity, missing or invalid
provenance, duplicate item IDs, or `unknown` status carrying items are rejected
without invoking the loader, repairing stored data, or disclosing requirement
text.
