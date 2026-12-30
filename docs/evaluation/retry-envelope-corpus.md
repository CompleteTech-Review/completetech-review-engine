# ResilienceGuard retry envelope corpus v1

`fixtures/evaluation/retry-envelope-corpus-v1/corpus.json` is a fictional,
independently labeled corpus for `assessRetryTimeEnvelopes`. Its schedules and
labels are written from the stated worst-case formula: attempts multiplied by
the per-attempt maximum, plus one supplied delay maximum per retry. Equality
fits because the deadline is inclusive. The corpus covers exact deadline
equality (25 ms), a 1 ms overrun (25 ms against 24 ms), one attempt with no
delays (8 ms), and a corrected three-attempt schedule (40 ms against 40 ms).
It also labels a delay-count mismatch, unsafe integer total, and missing attempt
bound as unavailable `unknown` results.

The attempt-count trap has two attempts, each capped at 10 ms, and one 5 ms
retry delay. Its expected worst case is 25 ms, so it exceeds the 20 ms deadline
by 5 ms. Reinterpreting it as one attempt with no retries produces a 10 ms fit;
the test asserts that the mistaken count changes the result.

Run the focused evaluation from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-envelope-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact eight case IDs and compares each case's complete
decision, source, deadline, worst-case, excess, and unknown reason against its
literal labels. Each observation can match at most one label. It separately
scores excessive schedules by exact source and by `(source, worstCaseMs)` and
`(source, excessMs)`. For both numeric measures the corpus has 2 true positives,
0 false positives and 0 misses, giving precision 1 and recall 1. Source scoring
has the same result. The independently counted unavailable results are 3
expected and 3 observed; they are not scored as clean or excessive schedules.
Changing a source label or worst-case label produces one false positive and one
miss, demonstrating that incorrect labels affect the score.

Before this corpus, the assessor already handled bounded attempt and delay
inputs, inclusive deadlines, one-attempt schedules, unknown reasons and unsafe
arithmetic; its unit tests covered those behaviors. This evaluation adds the
independent fictional schedule labels and the corpus scoring test. It does not
use the retry-policy syntax corpus, measure extraction or runtime behavior, or
set a quality floor or CI regression policy. The companion evaluation data,
quality-floor decision and CI policy remain open for their respective owners.
