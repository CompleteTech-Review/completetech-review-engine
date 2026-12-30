---
'@ctr/evidence': minor
---

Add offline `checkHelmVolumeKeyCoverage` helper to report missing explicitly
selected ConfigMap keys for direct and projected workload volumes while
separating optional references, unfiltered mounts, unavailable key inventories,
ambiguous resources and unresolved ConfigMap objects.
