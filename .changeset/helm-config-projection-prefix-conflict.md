---
'@ctr/evidence': minor
---

Add internal offline `checkHelmConfigProjectionPrefixConflicts` helper to find
newly incompatible file-versus-directory prefix conflicts between ConfigMap
and Secret sources in a projected volume across baseline and candidate renders.
