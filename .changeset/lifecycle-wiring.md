---
'@ctr/core': minor
'@ctr/review': minor
---

Add persisted lifecycle row mapping (including the snake_case pg row shape) and
publication/consensus/feedback signal adapters. The review pipeline records deduped
per-finding lifecycles, applies per-finding dissent and explicit consensus/feedback
signals, and the dry-run publisher plans published events for confirmed findings.
Reopen is handled by lifecycle epochs in the follow-up migration.
