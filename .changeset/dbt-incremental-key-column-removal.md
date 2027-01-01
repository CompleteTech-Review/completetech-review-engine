---
'@ctr/evidence': patch
---

Add an offline dbt incremental merge key projection comparison that reports stable key components removed from explicit output column inventories and leaves unknown SQL projections inconclusive at `model_inferred`.
