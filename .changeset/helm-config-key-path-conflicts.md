---
'@ctr/evidence': minor
---

Add internal offline `checkHelmConfigKeyPathConflicts` helper to detect
distinct ConfigMap keys explicitly mapped to the same relative file path in a
rendered volume and to report path overlaps across ordered ConfigMap sources in
projected volumes separately from proven render failures.
