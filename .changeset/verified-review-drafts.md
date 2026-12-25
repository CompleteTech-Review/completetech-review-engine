---
'@ctr/db': patch
'@ctr/github-app': patch
'@ctr/worker': patch
---

Skip verified draft deliveries without stopping the queue consumer. Check the PR's live draft status before and after review capture, and allow a later ready event for the same head.
