---
'@ctr/evidence': patch
---

Capture `ports.execute` and `ports.ingest` with `ports` as receiver before starting execution in `runToolPackReport`, keeping active tool reports attached to their selected callbacks while allowing subsequent invocations to use updated callbacks.
