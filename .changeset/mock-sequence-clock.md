---
'@ctr/worker': patch
---

Cap the shared timeout budget in `executeMockStageSequence` with a monotonic clock (`performance.now()`) floored to whole milliseconds so backward wall-clock jumps cannot extend stage timeouts or allow late completions past exhaustion. Forward wall-clock cutoffs, cancellation precedence, the 10-second per-stage ceiling, the single-stage default, and all persisted execution and Temporal contracts remain unchanged.
