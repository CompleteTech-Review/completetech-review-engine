# Fallback list revision rollover

This note documents the offline test in
`packages/model-registry/test/fallback-list-rollover.test.ts`, which exercises an
approved fallback list revision changing between a recorded substitution and replay
using `decideRecordedFallbackSubstitution`.

## Scenario

A tenant-scoped in-memory `FallbackReceiptPort` retains two valid fallback list
revisions validated with `validateFallbackList`:

- **Revision 1** (`version: 1`): `[otherReviewerAliasV1, anthropicCandidate, mockCandidate]`
- **Revision 2** (`version: 2`): `[otherReviewerAliasV2, mockCandidate, anthropicCandidate]`

Revision 2 remains valid against the tenant catalog, reverses the eligible
independent candidate order, and introduces a new alias (`otherReviewerAliasV2`)
that resolves to the same independently supplied reviewer fingerprint (`openai`)
as `otherReviewerAliasV1`.

## Local Vitest command

From the repository root (if workspace dependency builds are not yet present,
build them first with `pnpm --workspace-concurrency=1 --filter @ctr/model-registry^... build`):

```bash
pnpm --filter @ctr/model-registry exec vitest run --maxWorkers=1 test/fallback-list-rollover.test.ts
```

## What the test establishes

- Both list revisions validate cleanly against the tenant catalog while reversing
  the eligible order and introducing a distinct alias for the other reviewer's
  provider fingerprint.
- After revision 2 becomes latest while revision 1 is retained, replaying a
  recorded decision pinned to revision 1 returns `replay: 'identical'` against the
  original `listPin` (`version: 1`), preserving the selected candidate and stored
  rejection reasons.
- A reader that returns a mismatched revision (`version: 2` when `version: 1` is
  pinned) or a mismatched list ID is refused with
  `{ outcome: 'incomplete', reason: 'list_revision_mismatch' }` and writes no
  receipt.
- Reusing the same decision identity with a different list pin or eligibility
  policy returns `{ outcome: 'incomplete', reason: 'record_conflict' }` without
  overwriting the stored receipt.
- A fresh decision pinned to revision 2 rejects the new alias of the other reviewer
  as `not_independent`, selects only an eligible independent candidate in the
  reversed order, records ordered rejection reasons (`not_independent`,
  `model_blocked`), and returns `no_candidate` without storing a receipt when all
  independent candidates are blocked.
- When the pinned revision is removed or unavailable while revision 2 remains
  latest, the composition returns
  `{ outcome: 'incomplete', reason: 'list_unavailable' }`, only requests the
  pinned revision, and never falls through to the latest list.
- Retained revisions and recorded receipts remain isolated per tenant even when
  two tenants share the same `runId`, `stage`, and `decisionId`.

## Scope and limits

This test exercises the offline composition contract only with an in-memory port
and independently supplied fingerprints. It does not perform model activation,
provider traffic, durable database storage, or workflow-runtime integration.
