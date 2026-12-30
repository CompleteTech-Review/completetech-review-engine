---
'@ctr/evaluation': patch
---

Enforce actual string types for all six agent, preset and model name and version dimensions in `groupedReceiptReport`, matching the recorded configuration validator so numbers, booleans and single-element arrays are rejected instead of coerced.
