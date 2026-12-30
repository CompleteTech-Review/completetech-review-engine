# Comprehensive batch evidence smoke

The focused smoke test loads the committed Comprehensive workflow template and
calls `runComprehensiveSmoke` with seven synthetic specialists. With the template's
concurrency limit of two, this runs three complete batches and a one specialist
tail; the mandatory specialist is in that tail. In the first run, one specialist
omits its own required evidence while its sibling succeeds, and returning that
sibling's evidence does not meet the first specialist's requirement. Later batches
and the mandatory tail still receive ledger outcomes, while replay prevents finish.

The repaired run resolves each batch's controlled handler promises in reverse
order, without timers. It checks that completion order does not change sorted
ledger records or replay, and measures a peak of two active handlers.

This is an offline graph, ledger and evidence smoke using synthetic handler results.
It does not exercise runtime scheduling, policy decisions, providers, GitHub,
Temporal or durable storage. The focused command is:

```sh
pnpm --filter @ctr/core exec vitest run test/comprehensive-batch-evidence.test.ts --maxWorkers=1
```
