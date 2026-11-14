---
'@ctr/db': patch
---

Make concurrent equal tenant authorization audit retries converge across overlapping unique constraints while preserving fail-closed rejection of conflicting payloads and cross-tenant event IDs.
