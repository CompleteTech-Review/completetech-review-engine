# Receipt-filtered range conflicts

`apps/worker/test/receipt-filtered-range-conflicts.test.ts` exercises the interaction
between trusted projected fingerprint history and overlapping multiline suggestion
candidates in `previewAdmittedSuggestionsWithPostedFingerprints`. It uses a synthetic
two-read `AdmittedCaptureReader` and `projectPostedFingerprintHistory` with no GitHub
writes and no changes to existing composition policy.

## Covered cases

- **Overlapping baseline:** When both overlapping multiline candidates (`overlap-posted`
  on lines 1–3 and `overlap-surviving` on lines 2–4) are eligible, the existing
  composition policy (`selectNoiseBudget` in `@ctr/review`) does not suppress overlapping
  ranges and emits both suggestion blocks. Applying those emitted edits together collides
  on lines 2–3.
- **Receipt-filtered parity with control:** Marking `fp-overlap-posted` as a confirmed
  inline receipt from an earlier push keeps `overlap-posted` summary-only (excluded from
  `inlineFindingIds`, `review.comments`, and `postedOnSuccess`). The emitted comments,
  finding budget counts, `postedOnSuccess`, and empty `writes` match a control preview
  with the posted edit omitted and original finding indices and line ranges kept intact.
- **Adjacent, independent, and mismatched edits:** With `overlap-posted` filtered out,
  the surviving multiline edit (lines 2–4), an adjacent non-overlapping edit (lines 5–6),
  and a third independent edit (lines 8–9) apply cleanly together to the exact reviewed
  content. A candidate with mismatched expected text (line 11) stays an ordinary
  positioned comment without a suggestion fence and does not disrupt the other edits.
- **Reverse-order candidates and ranges:** Reversing candidate and range input arrays
  produces identical emitted comments, budget IDs, and `postedOnSuccess`.
- **Second-read revocation:** Throwing on the second `reader.read()` rejects the preview
  and produces no output after two read calls without closing the reader.
- **Blocked receipt projections:** Incomplete, ambiguous, and conflicting receipt batches
  return `{ status: 'blocked', reason }` from `projectPostedFingerprintHistory` rather
  than falling back to an empty history.

## Scope limits

- All checks run offline against synthetic admitted-capture fixtures and caller-supplied
  receipt batches; no live GitHub writes, receipt persistence, or authorization checks
  are exercised.
- The existing composition policy does not perform automatic overlap suppression when two
  eligible multiline suggestions share lines; this note records that observed behavior
  without altering composition rules.
