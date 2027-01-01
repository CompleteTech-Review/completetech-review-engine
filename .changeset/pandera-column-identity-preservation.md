---
'@ctr/review': patch
---

Preserve exact nonblank Pandera column names (including leading and trailing whitespace) through validation, deduplication, attribution matching, and evidence reference generation instead of trimming them with the shared identity schema. Keep dataframe checks distinct and retain existing constraints on dataset and schema revision.
