# Open PR sweep page budget

`OpenPrSweepPorts` accepts an optional `maxPagesPerListing` limit for the paged
coordinator in `apps/worker/src/open-pr-sweep.ts`. When supplied, it must be a
positive safe integer and is validated and captured when `createOpenPrSweep` is
called. Callers that omit `maxPagesPerListing` keep unbounded paging, and legacy
async-iterator readers remain unrestricted.

The budget is tracked separately for each listing scope:

- installation listing: one budget per sweep `run()`
- repository listing: reset for each installation
- open-head listing: reset for each `(installation, repositoryId)`

Every returned page counts toward its listing's budget, including empty pages.
A listing whose final page has `next: null` exactly at `maxPagesPerListing`
succeeds. If the page at the limit still returns a non-null continuation, the
coordinator finishes processing rows from that page so admitted work is
preserved, then marks that listing incomplete by incrementing `failed` without
issuing an extra read. Independent scopes continue where possible: a repository
budget overrun still continues to other installations, and an open-head budget
overrun still continues to other repositories and installations.

Because an exhausted listing produces `failed > 0`, `createSweepReporter` records
the sweep as incomplete and resets its consecutive missed-work streak until
subsequent complete positive sweeps occur. Operational page limits, sweep
cadence, and retry policy remain the caller's responsibility.
