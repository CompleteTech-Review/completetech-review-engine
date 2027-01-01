---
'@ctr/evidence': patch
---

Add an internal helper and evaluation corpus to detect columns where the last error-level dbt test moves away while a warning-level check of the same kind remains, keeping incomplete inventories, unresolved configuration, and non-comparable custom failure conditions separate as uncertain `model_inferred` evidence.
