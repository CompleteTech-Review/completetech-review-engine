# Cumulative receipt history across three pushes

`packages/review/test/receipt-history-three-pushes.test.ts` exercises
`projectPostedFingerprintHistory` and `planReviewWithPostedFingerprints` across
three synthetic heads in a single pull request when an earlier finding disappears
for one push and then returns.

## Three-push sequence

All three pushes share the same `tenantId`, `repository`, `pullRequestNumber`,
and `fingerprintIdentity` (`ctr-finding/v2`, `typescript-5.9.3/ast-v1`). The
complete receipt batch is rebuilt from scratch at each step.

1. **Head 1 (`A`)**: An empty complete batch projects to an empty fingerprint
   list. Planning selects `A` inline and proposes `fp-finding-a` in
   `postedOnSuccess`. Receipt `receipt-a` confirms `A` inline.
2. **Head 2 (`B`, `A` omitted)**: Rebuilding the complete batch with `receipt-a`
   keeps `fp-finding-a` in `history.fingerprints`. Finding `A` is absent from
   head 2's review findings, so planning selects `B` inline and proposes
   `fp-finding-b`. Receipt `receipt-b` confirms `B` inline.
3. **Head 3 (`A`, `B`, `C` with one inline slot)**: Rebuilding the complete
   batch with `receipt-a`, `receipt-b`, a replay of `receipt-a` after
   `receipt-b`, a confirmed summary-only occurrence of `C`, and a failed inline
   attempt for `C` projects strictly `[fp-finding-a, fp-finding-b]`. Even with
   higher confidence than `C`, both `A` and `B` collapse to the summary before
   spending the single inline slot, leaving `C` eligible inline and returning
   `[fp-finding-c]` in `postedOnSuccess`.

A control plan that omits `receipt-a` shows `A` displacing `C` from the single
inline slot, confirming that cumulative history—not head-2 absence—keeps `A`
summary-only.

## Why omission on one head conveys no resolution

Receipt history records **confirmed inline publications** for a pull request
scope, not whether a finding is currently open or resolved. Omitting `A` on head
2 only means `A` was not reported in that head's review result; it could be
absent because the diff changed, a check skipped it, or the finding temporarily
disappeared.

Because omission carries no resolution state:

- `receipt-a` must remain in the cumulative batch on later heads.
- `projectPostedFingerprintHistory` does not drop earlier confirmed inline
  receipts when a finding is absent from an intermediate head.
- If `A` reappears on head 3, it stays summary-only instead of consuming the
  inline budget meant for newly introduced findings.

## Fail-closed checks

Planning does not proceed with a partial or contradictory inventory:

- Replaying `receipt-a` with a different placement, fingerprint, or outcome
  returns `{ status: 'blocked', reason: 'conflict' }`.
- Marking the final batch `complete: false` returns
  `{ status: 'blocked', reason: 'incomplete' }`.

## Scope and boundaries

This test is offline and self-contained. It does not depend on durable storage,
live GitHub APIs, finding resolution policy, or fingerprint codec migration.
Those concerns remain outside `projectPostedFingerprintHistory` and
`planReviewWithPostedFingerprints`.
