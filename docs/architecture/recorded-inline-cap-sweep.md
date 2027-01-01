# Recorded inline cap sweep

`packages/evaluation/test/recorded-inline-cap-sweep.test.ts` composes one synthetic
blocking review at request policy caps zero, one, three and five. Its four recorded
finding occurrences include three competing at the same eligible diff location and
one occurrence whose path is absent from the diff. The publisher and the request
policy layer are the existing supported paths; the test does not change production
behavior.

The test replays each publication through `replayRecordedEvaluation` and audits it
through `auditRecordedInlineNoiseBudget`. It checks occurrence totals and placement,
stable scoring and the blocking outcome, then supplies an invalid inline/summary
partition as a negative control. The cap values demonstrate zero, below, exactly at
the three eligible occurrences, and above that count. The above-cap result is not
expected to fill its cap because only three occurrences have a valid position.

This is synthetic evidence about local composition and replay only. It does not
establish behavior on real pull requests, GitHub acceptance, or M1 exit-gate evidence.
