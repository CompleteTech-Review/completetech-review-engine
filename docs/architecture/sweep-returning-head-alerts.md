# Returning heads in scheduled sweep reporting

`apps/worker/test/sweep-returning-head-alerts.test.ts` composes the offline open-PR
sweep, the recovery admission adapter, one shared atomic admission stand-in, and the
missed-work reporter. Across three fake-timer ticks, installation A's pull request
moves from head A to head B and returns to head A. A second installation presents the
same repository, pull number, and head A; its tenant, pull request, snapshot, and
processing key remain isolated.

The fixture runs twice. In one run webhook admission already owns the first A key
when the sweep reaches it; in the other, the sweep admits the key before a webhook
retries it. Both paths use the same processing-key function and admission map. The
assertions enumerate all resulting keys and durable enqueue records, showing that
returning to A reuses A's original key and does not enqueue a second run. The
per-tick sweep counts match newly admitted records: a reuse-only final tick exports
zero and resets the consecutive-positive streak, so it produces no alert.

This proves the offline composition and its deterministic fixture behavior. It does
not prove durable database concurrency, a production scheduler or inventory, metric
export, or external alert delivery; those still require the production adapters and
their operational verification.
