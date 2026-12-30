# Provider breaker window ownership

`decideProviderBreakerRetry` captures its breaker inputs (`tenantId`,
`providerRevision`, `threshold`, and `failures`) once before iterating so the
entire validation and threshold check operates on a single validated snapshot.

While scanning `failures`, the helper reads each row's primitive fields
(`attemptId`, `tenantId`, `providerRevision`, and `sequence`) once before
validation and stores only the owned primitive `sequence` value keyed by
`attemptId`. It never retains references to caller-supplied row objects.

This ensures an iterator that reuses and repopulates a single failure record
object cannot mutate previously recorded attempt sequences:

- Conflicting replays for an earlier attempt fail with
  `Conflicting provider failure evidence`.
- Identical replays for the same attempt and sequence count once.
- Distinct ordered attempts open the breaker at the exact snapshotted
  `threshold`.
- Existing stage retry classifications for `cancelled`, `unknown_side_effect`,
  `permanent`, and exhausted retries are preserved.

Window selection, durable persistence, and provider calls remain outside this
helper.

Run the focused tests with:

```bash
pnpm --filter @ctr/worker exec vitest run test/breaker-window-ownership.test.ts test/provider-breaker.test.ts --maxWorkers=1
```
