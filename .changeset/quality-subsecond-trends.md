---
'@ctr/web': patch
---

Order `AgentSeries` observations chronologically by whole-second epoch time and normalized fractional-second digits so canonical UTC timestamps with optional sub-second and sub-millisecond precision render in the right order without altering displayed timestamps or observation IDs.
