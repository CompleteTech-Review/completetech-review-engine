# TestPilot current-head evidence check

`assembleCurrentTestpilotHeadEvidence` in
`apps/worker/src/testpilot-current-head.ts` wraps
`assembleTestpilotHeadEvidence` with a pre-collection and post-collection check
of the current pull request identity and head SHA.

## Flow

1. **Snapshot expected binding once.** Before any asynchronous read, the helper
   copies `installationId`, `repositoryId`, `repository`, `pullRequestNumber`
   and `head` into a fresh object and validates them. It also snapshots
   `changedFiles` so later caller mutations cannot alter comparison or assembly.
2. **Pre-collection read.** The injected `readCurrentHead` reader is called
   before invoking either evidence source. If the observation is unavailable,
   invalid, has a different pull request identity, or reports a different head
   SHA, the result is immediately withheld and neither `checks` nor `coverage`
   is called.
3. **Assembly.** When the initial check matches, `assembleTestpilotHeadEvidence`
   collects check runs and per-test coverage in parallel. Each source remains
   independently validated and retains the assembler's distinction between
   unavailable checks and unavailable coverage.
4. **Post-collection read.** Before returning usable evidence, `readCurrentHead`
   is called a second time. If the head moved, identity changed, the observation
   is invalid, or the final read fails, the combined evidence is discarded and
   returned as `status: 'withheld'` with no check details, coverage payloads or
   error messages.

Both `current` and `withheld` outcomes remain read-only and carry
`evidenceLevel: 'model_inferred'`.

## Observation window

Two reads bracket collection, which narrows staleness to a bounded window but
does **not** provide an atomic transaction across GitHub or coverage storage:

- A push can land after the initial read and be caught by the final read, which
  withholds the result.
- A push can still land **after** the final read returns and before a caller
  acts on the returned evidence.
- A head can move away and back (ABA) between the two reads without changing the
  observed SHA, though the assembled sources are still bound to the expected
  SHA.

Callers that publish comments, set check statuses or make merge-blocking
decisions must enforce their own live current-head verification at the point of
side effect.

## Verification scope

`apps/worker/test/testpilot-current-head.test.ts` exercises this helper offline
with deferred readers covering:

- an unchanged head with overlapping per-test LCOV reports,
- a stale initial observation (verifying sources are not called),
- a push while checks are pending and while coverage is pending,
- a failing final current-head read,
- an identity change on the final read,
- an invalid or throwing initial observation,
- preserved distinction between unavailable checks and unavailable coverage
  when the head stays current, and
- expected binding snapshotting against caller mutation.

It does not verify live GitHub API behavior, token issuance, repository
authorization, webhook delivery ordering, or test execution in a sandbox.
