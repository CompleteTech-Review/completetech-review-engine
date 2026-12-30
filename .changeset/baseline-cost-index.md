---
'@ctr/evaluation': patch
---

Index baseline cost evidence by grouped receipt identity and accumulate coverage
counts as runs, mappings, and observations are validated. This removes repeated
full scans as the number of groups grows.
