# Scoped merge-group rerun and result history projection

`packages/review/test/scoped-merge-result-history.test.ts` connects
`createMergeGroupScopedExecution` to `projectResultHistory` for a dependency
rename (`deps/old-manifest.json` → `deps/new-manifest.json`) that selects two
specialists (`alpha-deps` and `beta-deps`) while leaving `unrelated-api` and
`unrelated-docs` unselected.

## Why completion receipts alone cannot establish a verdict

A `MergeGroupSpecialistReceipt` returned by `createMergeGroupScopedExecution`
contains only `{ agentId, headSha }`. It confirms that the injected callback
echoed the dispatched specialist identity and exact merge-group head SHA. It
does not carry a substantive review outcome (`blocking`, `non_blocking`, or
`incomplete`), findings, or evidence that inputs were authenticated.

Because of that, receipts alone cannot tell a caller whether a completed
specialist found a blocker or cleared the change. The test therefore keeps an
independent synthetic inventory of substantive outcomes keyed by
`(headSha, agentId)`, and passes `projectResultHistory` only:

- the original PR-head rows (`stale: true` under the merge-group head), and
- substantive outcomes for `completed` receipts whose `headSha` matches the
  merge-group head, with the selected agents as `requiredAgents`.

## Scenarios covered

- **Partial cancellation:** `alpha-deps` completes before abort; abort fires
  during `beta-deps`, which is marked `cancelled`. The conclusion is
  `incomplete` and old PR `non_blocking` rows stay visible as `stale: true`
  without filling the missing specialist.
- **Mismatched receipt:** `beta-deps` echoes the PR head instead of the
  merge-group head and is marked `mismatched_receipt`. The conclusion is
  `incomplete` and old PR successes remain stale.
- **Failed specialist:** `alpha-deps` throws while `beta-deps` still runs and
  completes. The conclusion is `incomplete` because `alpha-deps` has no current
  outcome on the merge-group head.
- **Complete blocking result:** both selected specialists return matching
  receipts, and the independent inventory marks `alpha-deps` as `blocking`. The
  conclusion is `blocking` even when earlier PR rows were `non_blocking`.
- **Old blocker on a clean group:** the original PR rows include a `blocking`
  result for `alpha-deps`, while both selected specialists have `non_blocking`
  outcomes on the merge-group head. The old blocker stays visible with
  `stale: true` and does not override the `non_blocking` group conclusion.

Every scenario also verifies that unrelated agents are never dispatched and
that the check-run writer is never called during scoped runs.

## Scope and limits

This is an offline unit test combining two existing seams. It does not change
dashboard UI, merge policy, or check publication, and it does not establish
GitHub delivery authentication, durable result storage, finding reconciliation,
or live specialist execution.
