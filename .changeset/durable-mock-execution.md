---
'@ctr/worker': patch
'@ctr/db': patch
---

Add explicitly configured mock review execution over a trusted persisted run, with
bounded owned workers and atomic immutable execution evidence before terminal status.
Unconfigured workers remain incomplete; no live publication or provider is enabled.
