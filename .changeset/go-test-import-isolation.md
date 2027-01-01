---
'@ctr/evidence': patch
---

Add an internal offline comparator that separates Go internal and external test imports from production imports while reusing `go-import-graph` for production cycle detection.
