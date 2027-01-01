---
'@ctr/review': patch
---

Validate aggregate check timestamps as real UTC instants, retain the
acknowledged start timestamp, and reject backward completion clocks as a
configuration error before any annotation append or completion write.
