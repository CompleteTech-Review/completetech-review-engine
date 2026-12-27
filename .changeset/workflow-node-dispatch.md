---
'@ctr/worker': patch
---

Add offline pinned workflow node dispatch for admitted triggers, routing and injected node handlers.
Keep terminal records bound to the dispatched node even if a handler mutates its input.
Isolate dependency outputs using a caller-provided copier before invoking handlers.
Skip dependency output checks and copying when the router or handler is unavailable.
