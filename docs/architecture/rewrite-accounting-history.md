# Offline draft rewrite accounting history

`adaptRewriteAccountingHistory` composes the ADR 0006 interview quote with
`decidePlanningUnitAccounting` from a trusted session scope, an explicit interview
duration and a complete ordered `OwnedDraftVersion` history. It requires versions
starting at 1 with no gaps, all bound to the scoped session. Version 1 must have no
answer identity; each later version must carry a nonblank answer reference and
fingerprint. Reused answer references in committed versions and conflicting explicit
identity fingerprints are rejected.

Chargeability is supplied explicitly as answer reference and fingerprint pairs. A
preview or committed version by itself does not mark a rewrite chargeable. Explicit
identities must match a committed noninitial version. Repeated delivery of the same
identity is idempotent, while a different fingerprint for the same reference fails.
The adapter maps selected committed versions to stable `draft-N` identities before
calling the existing accounting decision function. The initial draft is never a
rewrite. Replaying `reviseDraftFromAnswer` for an already consumed answer returns its
existing version history, so it cannot add a second chargeable version.

The returned quote and intents are pure values. A latest verified receipt settles
the quote plus selected rewrites; a stale receipt is rejected, and abandonment
releases that same reserved total. The adapter does not infer verification or
chargeability, write a ledger, authorize billing or integrate payment. Durable
history completeness and trusted scope/chargeability attestations remain the
integration caller's responsibility.

Run the focused suite with:

```sh
pnpm --filter @ctr/planner exec vitest run test/rewrite-accounting-history.test.ts --maxWorkers=1
```
