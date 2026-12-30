---
'@ctr/github-app': patch
---

Fix `Link` header parsing in delivery listing pagination so parameterized, reordered, and multi-token `rel="next"` links are validated instead of causing false completeness.
