# Per-agent check cross-run recovery

`packages/review/test/agent-check-cross-run-recovery.test.ts` replays two
publications against the same head SHA with local recording writers. Both rosters
include `alpha` and `beta`, but have different skipped agents and different
successful prefixes before the acknowledgement loss at `beta`.

## Replay inputs and expected observations

- Run `cross-run-a` has completed `alpha`, `beta`, and `gamma`, with `skip-a`
  skipped. Its writer records `alpha`, records `beta`, then loses the `beta`
  acknowledgement. The first creator therefore confirms `alpha` and reports
  `beta` as uncertain.
- Run `cross-run-b` has completed `omega`, `alpha`, `beta`, and `delta`, with
  `skip-b` skipped. Its writer records `omega`, `alpha`, and `beta`, then loses
  the `beta` acknowledgement. The first creator confirms `omega` and `alpha` and
  reports `beta` as uncertain.
- A combined same-head inventory is evaluated with each run's own roster,
  confirmations, and uncertain agent. Each planner must match checks by that
  run's external ID, head, name, and dashboard URL. Run A's unresolved `beta`
  must remain unresolved when its inventory contains only run B's `beta` record.
- Once each inventory is correctly partitioned, each run's own recorded
  uncertain `beta` is confirmed. Resumed creators receive only `gamma` for run A
  and `delta` for run B. The final requested rosters are `alpha, beta, gamma`
  and `omega, alpha, beta, delta`, each exactly once.
- Every record keeps the shared head SHA and its own run dashboard URL. The
  disabled control run makes no requests and its resume plan remains empty even
  when same-head observations from an enabled run are present.

## Limits

This is a deterministic offline proof of creator and planner behavior using
in-memory writers. It does not exercise GitHub inventory filtering, live check
creation, durable intent storage, concurrent processes, or publication wiring.
Callers still need to provide complete, correctly scoped inventory and durable
per-run recovery state; the test cannot establish those production guarantees.
