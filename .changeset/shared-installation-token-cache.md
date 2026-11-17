---
'@ctr/github-app': patch
---

Share one process-local installation-token cache across call paths, keyed by exact repository and permission scope and served until expiry minus 60 seconds; lifecycle reconciliation now reuses its metadata token instead of minting on every capture.
