# Regression and publication history replay

`packages/review/test/regression-publication-replay.test.ts` exercises the boundary
between offline finding reconciliation (`runMockReviewWithReconciliation`), receipt
history projection (`projectPostedFingerprintHistory`), and publication planning
(`planReviewWithPostedFingerprints`) for a single synthetic pull request across four
heads. All fingerprints are real computed `ctr-finding/v2` (`typescript-5.9.3/ast-v1`)
values emitted by the mock review pipeline and `MockModelGateway`.

## Four-head replay

1. **Initial head**: `runMockReview` emits one confirmed inline-eligible
   `security/no-eval` finding at line 2 of `src/target.ts`. With a complete empty
   receipt batch, `planReviewWithPostedFingerprints` selects it inline and proposes
   its fingerprint in `postedOnSuccess`.
2. **Line shift**: Three comment lines shift the same `eval` call to line 5.
   `runMockReviewWithReconciliation` reports `classification: 'unchanged'`,
   `reason: 'matched'`, and `currentLine: 5`, while the projected receipt batch
   (containing the replayed confirmed inline receipt plus summary, planned, and
   failed controls) suppresses the repeat inline comment into the summary.
3. **Fix**: Replacing `eval(value)` with `value.trim()` produces
   `classification: 'resolved_in_observed_scope'` and `reason: 'absent'` with no
   current findings. That observation does not alter the confirmed inline receipt
   history.
4. **Recurrence under a tight noise budget**: Reintroducing `eval(value)` at line 3
   is reconciled against the retained head-2 source bytes (where the target
   fingerprint existed) with caller-asserted prior state `'resolved'`, yielding
   `classification: 'regressed'`, `reason: 'matched'`, and `currentLine: 3`. A
   genuinely new `security/no-eval` finding in `src/new.ts` is evaluated under
   `maxInlineComments: 1`. Because confirmed inline history still suppresses the
   recurring fingerprint into the summary, the new finding remains eligible and
   occupies the single inline slot.

## What limits conclusions

- **Incomplete or ambiguous receipt history**: `projectPostedFingerprintHistory`
  blocks with `reason: 'incomplete'` when `complete` is `false` and with
  `reason: 'ambiguous'` when any observation has outcome `'ambiguous'`, returning no
  history to the planner.
- **Unverified prior bytes**: Supplying head 3's fixed file as prior evidence fails
  target verification and yields `classification: 'unknown'` with
  `reason: 'target_unverified'`. Retained source evidence from a head containing the
  target fingerprint is required.
- **Ambiguous current anchors**: Two indistinguishable `eval(value)` calls in the
  same function fail closed inside `runMockReviewWithReconciliation` with
  `FingerprintAnchorError` (`code: 'UNANCHORABLE'`) during mock review anchor
  extraction rather than guessing a line match or reporting a resolution.

## Scope and boundaries

This replay is offline and uses synthetic snapshots, caller-asserted prior state,
and caller-supplied receipts. It does not change the fingerprint codec, noise-budget
policy, publisher transport, or persistence layer. It does not authenticate Git
contents, ancestry, or receipts, nor does it provide durable cross-run storage or
live never-repost enforcement. Those remain open requirements under `#780` and
`#397`.
