# TestPilot context attribution corpus

`fixtures/evaluation/testpilot-context-attribution-corpus-v1/corpus.json` replays three fixed-ID revisions through `evaluateTestPilotCi`: seeded mixed evidence, a corrected revision, and an independent clean revision. The seeded head combines a failed matched check, failed contextual coverage, an actual failed test, a runtime failure, skipped and passing tests, an unrelated finding ID, and a finding already at `runtime_verified`. Only the matched failed test and runtime failure promote their respective findings. Context check and coverage records establish matching context and card text, but do not promote evidence. Passing and skipped attempts also do not promote.

Independently authored expected labels compare each finding's evidence level and card, plus the aggregate summary, one to one. A deliberately perturbed finding label must fail that comparison. The valid finding-level promotion denominator has 2 expected promotions; replay yields 2 true positives, 0 false positives, and 0 false negatives: local precision 1.00 and recall 1.00. Two invalid snapshots (a stale head and duplicate evidence ID) are rejected before scoring and are reported as unscored inputs.

Replay command:

```bash
pnpm --filter @ctr/review exec vitest run test/testpilot-context-attribution-corpus.test.ts --maxWorkers=1
```

This is a local deterministic projection test. It executes no tests represented by the fixture and makes no external CI or GitHub calls. The metrics describe only these synthetic labels; they do not establish real CI provenance, an agent quality floor, or a regression policy.
