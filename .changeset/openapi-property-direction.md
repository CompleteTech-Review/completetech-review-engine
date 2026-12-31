---
'@ctr/evidence': patch
---

Add offline, bounded OpenAPI comparators for writable request properties becoming `readOnly` and guaranteed-readable `2xx` response properties becoming `writeOnly`, preserving both source locations and separating conflicting flags, unresolved composition, and unsupported references from confirmed changes.
