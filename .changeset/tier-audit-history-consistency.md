---
'@ctr/model-registry': patch
---

Add an internal bounded tier audit history helper that validates mapping and
pool revision consistency across nonadjacent snapshots before returning ordered
adjacent audit diffs without provider fingerprints.
