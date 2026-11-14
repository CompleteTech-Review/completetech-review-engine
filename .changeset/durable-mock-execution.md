---
'@ctr/worker': patch
'@ctr/db': patch
'@ctr/api': patch
'@ctr/web': patch
---

Add explicitly configured mock review execution over a trusted persisted run, with
bounded owned workers and atomic immutable execution evidence before terminal status.
Unconfigured workers remain incomplete; no live publication or provider is enabled.
Keep all image workspace manifests complete when the worker adds database and review
dependencies, including API and web production deploy contexts.
