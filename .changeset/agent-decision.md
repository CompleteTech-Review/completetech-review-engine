---
'@ctr/core': minor
'@ctr/review': minor
---

Add a deterministic agent decision policy function that combines findings with
mandatory-tool status. Required failed tools block; missing or skipped required tools
make the review incomplete; model votes are summarized but never decide the outcome.
