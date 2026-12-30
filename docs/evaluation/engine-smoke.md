# Offline evaluation engine smoke

The evaluation Vitest suite includes `engine-smoke.test.ts`, which runs both checked-in
quality corpora through the deterministic mock reviewer and exact scorer, then replays
the readiness policy corpus. It reports executed and total cases, aggregate quality
metrics and their availability, policy mismatches, elapsed monotonic time, and the
explicit budget. Existing mock misses remain visible in the false-negative counts.

Run the same local smoke from the repository root after dependencies are installed:

```sh
pnpm --filter @ctr/evaluation exec tsx src/engine-smoke.ts --budget-ms=30000
```

A budget is required and must be an integer from 1 to 120000 milliseconds. The command
fails for invalid inputs, incomplete case execution, readiness mismatches, or elapsed
time greater than the supplied budget. Equality with the budget passes. The tests inject
a monotonic clock to cover both timing boundaries. This runner is offline and does not
use credentials, GitHub, a database, or a provider. It makes no claim about hosted CI
timing or an appropriate production budget. Wiring a required check and choosing any
production budget remain owner/CI maintainer decisions; the credentialed
cross-repository workflow stays separate.
