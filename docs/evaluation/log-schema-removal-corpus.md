# Structured log schema removal corpus v1

`fixtures/evaluation/log-schema-removal-corpus-v1/corpus.json` contains four
fictional, fixed-ID inventory pairs for `compareStructuredLogContracts`. The seeded
revision removes `job.finished` and drops `status` from the similarly named,
surviving `job.finish`; labels distinguish the event, field and diagnostic kind.
The corrected revision restores both declarations while retaining an unrelated
optional `traceId`. An independent clean revision reorders declarations and adds
optional fields. No log payloads, production schemas or live telemetry are used.

Replay from the repository root with one Vitest worker:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-schema-removal-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test matches each diagnostic one to one using its kind, event, field when
present, and both types for type changes. The event removal produces only one
`removed-event` label; it produces no per-field labels for `job.finished`. A
deliberately perturbed event label yields 1 true positive, 1 false positive and
1 false negative (precision 0.5, recall 0.5), demonstrating that labels are
actually compared.

Across the three complete cases, replay gives 2 true positives, 0 false positives
and 0 false negatives: local precision is 2/2 = 1 and recall is 2/2 = 1. The
corrected and independent clean cases each produce no diagnostics and are checked
against empty labels; by themselves their precision and recall denominators are
zero. `incomplete-inventory-unscored` is the sole unscored case: it returns an
inconclusive diagnostic and contributes nothing to either metric. Every result
preserves the `static_tool` evidence ceiling.

These measurements apply only to the small authored fixture and existing pure
comparator. They do not establish schema extraction quality or runtime behavior.
Companion evaluation data, quality floors and CI policy remain unchanged.
