# Sweep replay across a supplied installation inventory change

`apps/worker/test/sweep-installation-change-replay.test.ts` replays a scheduled
recovery sequence where a repository leaves one installation's supplied
inventory page and appears in another installation's supplied inventory page
between ticks. It composes the existing `createOpenPrSweep`,
`createSweepRecoveryEnqueue`, `recoverOpenPullRequestHead`, and
`reviewRunProcessingKey` helpers against a local atomic admission ledger.

## What the local replay sets up

- The repository ID, pull request number, and head SHA stay constant while the
  installation ID and resolved internal records (`pullRequestId` and
  `commitSnapshotId`) change from installation A to installation B.
- Explicit frozen snapshot bindings map each `commitSnapshotId` to its tenant,
  installation, internal pull request ID, and head SHA. The local ledger rejects
  missing bindings, binding mismatches, and processing key mismatches.
- An unaffected repository shares installation A's repository page with the
  moved repository before the transition and remains in installation A after
  the transition.
- Four scheduled ticks run under fake timers:
  1. Both repositories are discovered under installation A and admitted.
  2. After the supplied inventory transition moves the repository to
     installation B, the replay injects either a stale pull request resolution
     (returning installation A's resolved pull request) or a stale snapshot
     resolution (returning installation A's snapshot).
  3. Resolution returns installation B's records, either with no prior webhook
     run or after a webhook-equivalent call already admitted installation B's
     snapshot.
  4. A final scheduled tick repeats the transitioned inventory and reuses all
     admitted runs.

## What the local replay establishes

- A stale pull request resolution under the new installation fails before
  snapshot lookup or admission, yielding `{ admitted: 0, reused: 1, failed: 1 }`.
- A stale snapshot resolution under the new installation fails after snapshot
  lookup and before admission, yielding `{ admitted: 0, reused: 1, failed: 1 }`.
- The unaffected repository is reused on the same tick without being disturbed
  by the failed lookup or snapshot verification.
- A correct subsequent resolution under the new installation uses its own
  `reviewRunProcessingKey`, distinct from the old installation's key, and
  admits `{ admitted: 1, reused: 1, failed: 0 }` while keeping the old
  installation's ledger entry intact.
- When installation B's snapshot is already admitted through the webhook seam
  before the correct sweep tick, the sweep reuses that run
  (`{ admitted: 0, reused: 2, failed: 0 }`) without creating a duplicate entry.
- Repeating the tick under the transitioned inventory reuses both repositories
  (`{ admitted: 0, reused: 2, failed: 0 }`).

## What remains unverified

This replay exercises only supplied inventory transitions in memory. It makes no
assumptions about GitHub repository transfer behavior, webhook ordering, or
installation access revocation. The following remain unverified outside live
infrastructure:

- How GitHub represents repository moves across installations in live API
  pagination, including transient duplicates, gaps, or permission changes.
- Real database transactions, unique constraints, snapshot capture enforcement,
  and durable workflow enqueue handoff shared with webhook ingestion.
- Multi-worker concurrent sweeps, retries across process restarts, and
  production scheduling cadence or alerting.
