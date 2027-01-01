# Posted budget writer roundtrip

This note records the offline roundtrip verification of the v1 COMMENT-only publication
boundary after receipt filtering and noise-budget selection. It complements
[ADR 0003](../adr/0003-approve-capability.md), which decides that v1 ships no
`APPROVE` capability and instead publishes `COMMENT` reviews plus one required aggregate
check.

## What is verified

`packages/review/test/posted-budget-writer-roundtrip.test.ts` exercises the full local
path without network access or receipt storage:

1. **State-driven mock results:** `runMockReview` runs with
   `reviewEventPolicy: 'state_driven'` for both blocking (`src/eval-first.ts` and
   `src/eval-second.ts`) and clean (`src/types.d.ts`) inputs. In-memory
   `renderDryRunPayload` previews emit `REQUEST_CHANGES` for the blocking run and
   `APPROVE` for the clean run.
2. **Receipt projection:** `projectPostedFingerprintHistory` projects a complete batch
   containing a `confirmed` inline observation for the first blocking finding and a
   `failed` inline observation for the second blocking finding. Only the confirmed
   fingerprint is projected into planner history.
3. **Next-head planning and budget selection:** `planReviewWithPostedFingerprints` runs
   on the next commit head with that history. The confirmed blocking finding moves out
   of inline comments into summary-only reporting, while the finding whose prior inline
   observation failed remains eligible inline. A separate single-blocker case confirms
   that suppressing the only blocking finding leaves zero inline comments and still
   keeps `summary.blocking` as `true` and `check.conclusion` as `failure`.
4. **Local writer roundtrip and read-back:** the planned payload is persisted through
   both `storeDryRunPayload` and `MockReviewPublisher`. Both files are read back and
   checked against the plan for selected fingerprints, comment count, reviewed commit,
   review event (`COMMENT`), policy (`comment_only`), check conclusion and summary.
5. **Retry and overwrite refusal:** retrying both writers in the same directories
   leaves one consistent record with no stray temporary files. Attempting to replace a
   valid `COMMENT` record with a state-driven `REQUEST_CHANGES` or `APPROVE` preview
   throws at both writer boundaries and leaves the original record intact. Temporary
   directories are removed in `finally`.

## Boundaries and open items

- This verification is strictly offline and single-writer. Authorization, live GitHub
  writes, receipt storage and tenant opt-in policy enforcement are untouched.
- [ADR 0003](../adr/0003-approve-capability.md) governs v1: tenant configuration alone
  cannot enable `APPROVE` or `REQUEST_CHANGES` publishing. A later opt-in capability
  requires a new ADR, security review, path scoping, dismissal or supersession on new
  pushes and an audit record.
