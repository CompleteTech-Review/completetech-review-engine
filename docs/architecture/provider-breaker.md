# Provider breaker decision

`decideProviderBreakerRetry` composes the pure stage retry decision with a
caller-supplied ordered window of confirmed provider failures. Every record is
scoped to one tenant and exact provider revision and has a unique attempt ID and
positive sequence. Identical replay records for an attempt count once; conflicting
records, out-of-order unique records, and records from another scope are rejected.
The caller chooses both the window and which outcomes qualify as confirmed provider
failures. The helper does not classify provider errors or collect evidence.

The caller supplies an explicit positive threshold. Below it, an otherwise eligible
retry keeps the stage retry result. At or above it, that retry becomes
`breaker_open`. Attempt exhaustion, deadline exhaustion, permanent failure,
cancellation, and unknown side-effect outcomes retain their existing classifications.
In particular, an unknown side effect still requires reconciliation before another
external write. The helper performs no network calls, clock reads, waits, or
mutations, and no decision represents approval or completed work.

Run the focused test with:

```bash
pnpm --filter @ctr/worker exec vitest run test/provider-breaker.test.ts --maxWorkers=1
```

This is an offline decision helper only. The caller remains responsible for window
selection, failure qualification, tenant and revision binding, durable and
concurrent state, and dispatch-time checks. Breaker recovery rules, threshold
defaults, durable storage, and Temporal activation remain open.
