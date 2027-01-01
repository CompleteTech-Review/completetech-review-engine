---
'@ctr/github-app': patch
---

Enforce cancellation and timeout barriers across delivery listing transport settlement, response body reading, pagination cursor following, and result release so cancelled listings cancel pending readers and never return metadata or request another page.
