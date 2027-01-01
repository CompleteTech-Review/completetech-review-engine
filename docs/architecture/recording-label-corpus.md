# Prometheus recording rule label corpus

`fixtures/evaluation/recording-label-corpus-v1/corpus.json` is a versioned set
of synthetic normalized inventories replayed by
`packages/evidence/test/recording-label-corpus.test.ts` through
`compareRecordingRuleLabelLoss`. The expected lost labels are independently
listed as full `(ruleset, group, record, key)` identities, with base and head
source coordinates. Label values are present only as synthetic comparator input;
they are excluded from expected identities and scoring.

The retained-rule case covers explicit label loss in two rulesets that share a
group and record name, multiple removed keys, a same-named alert, an unrelated
removed recording rule, and unchanged labels whose map order changes. Replay
checks the complete diagnostics, including locations, and performs one-to-one
exact identity scoring. Its three expected labels score 3 true positives, 0
extras and 0 misses (precision 1.0, recall 1.0). Replacing one detected key with
a deliberately wrong key scores 2 true positives, 1 extra and 1 miss (precision
and recall 2/3). The omitted-base and parse-failed-head cases remain incomplete
with no diagnostics and receive no clean or scoring credit.

Run the replay locally with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/recording-label-corpus.test.ts --maxWorkers=1
```

Local result: one test file passed, one test passed. This synthetic replay does
not execute Prometheus or establish behavior for external corpora. External
corpus access, thresholds and release gates remain unchanged and open with their
respective owners.
