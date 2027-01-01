---
'@ctr/worker': patch
---

Capture the remediation cycle store, its `withLock`/`list`/`append` methods, and the `verify` callback with their receivers before asynchronous work so each execution stays on the store that owns its lock while fresh invocations remain free to use new ports.
