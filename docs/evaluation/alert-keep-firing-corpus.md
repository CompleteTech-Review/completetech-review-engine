# Prometheus `keep_firing_for` corpus v1

The seven fictional cases in `fixtures/evaluation/alert-keep-firing-corpus-v1/corpus.json`
replay the existing `compareAlertKeepFiringLoss` comparator. They cover a shortened
explicit interval, removal of an explicit setting, equivalent duration units, a
restored longer setting, a missing observation, a failed rule parse, and an unchanged
inventory. The shortening case repeats an alert name in separate groups to check that
the comparator attributes its finding to the correct group. Inputs and expected
results are versioned independently of production code.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/alert-keep-firing-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires the exact case IDs and unique IDs, then matches full change,
unresolved and incomplete diagnostics one to one. Changing the expected group on the
shortening label yields one extra and one miss, demonstrating that identity mismatches
are scored. In the local corpus, six cases have complete comparisons with three true
positive diagnostics, zero extras and zero misses (precision 1, recall 1). One
parse-failed case is incomplete and reported separately; it is not counted as a clean
comparison. The missing observation produces an unresolved diagnostic and likewise
cannot contribute a clean result.

These counts describe only this synthetic corpus and the comparator's documented
input subset. They are not operating thresholds, delivery tests, model or specialist
quality estimates, external evaluation results, or release gates. The comparator does
not parse Prometheus files or assess whether a duration is acceptable. External evals,
production code, quality thresholds and release gates remain unchanged.
