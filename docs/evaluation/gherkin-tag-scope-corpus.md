# SpecTrace Gherkin tag-scope corpus v1

The four fictional cases in
`fixtures/evaluation/gherkin-tag-scope-corpus-v1/corpus.json` provide
independent literal labels for `correlateScenarioTagTrace`. They cover tags
originating at feature, rule, scenario and Examples-group level; scenario names
reused across files and sibling rules; repeated inherited references; an
unmapped tag with its originating location; two distinct authorized targets
behind one ambiguous tag; an Examples-only requirement; a confirmed missing
target; and an incomplete inventory whose unmatched target stays `unknown`.
Expected labels are authored in the fixture and are not generated from helper
output.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/gherkin-tag-scope-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test runs the real helper on every case and matches complete records one to
one within each case, including exact requirement identifiers, effective
scenario or group locations, evidence or coverage status, and originating tag
locations where supplied. It rejects extra records, missed labels, wrong or
unexpected case IDs, and duplicate case IDs. A deliberately wrong identifier
or originating tag line produces a false positive and a miss; duplicate actual
results cannot consume a label more than once.

Measured fixture scores are:

| Outcome group       |  TP |  FP | Misses | Precision | Recall |
| ------------------- | --: | --: | -----: | --------: | -----: |
| `resolved`          |  11 |   0 |      0 |       1.0 |    1.0 |
| `unmapped`          |   2 |   0 |      0 |       1.0 |    1.0 |
| `ambiguousMappings` |   1 |   0 |      0 |       1.0 |    1.0 |
| `confirmedMissing`  |   1 |   0 |      0 |       1.0 |    1.0 |
| `unknownCoverage`   |   1 |   0 |      0 |       1.0 |    1.0 |

Unavailable case group (not exercised in this corpus):

| Outcome group      |  TP |  FP | Misses | Precision | Recall |
| ------------------ | --: | --: | -----: | --------: | -----: |
| `ambiguousTargets` |   0 |   0 |      0 |    `null` | `null` |

`ambiguousTargets` (competing authorized target records sharing the same
identifier) is measured separately in `spec-trace-baseline-corpus-v1` and is not
included in these scores.

These synthetic scores measure only `correlateScenarioTagTrace` on the listed
normalized inputs. A resolved link is `model_inferred` traceability and does not
prove that a requirement was fulfilled, that implementation or tests exist, or
that acceptance criteria passed. Unknown targets remain separate from evidence
of coverage. The corpus does not parse Gherkin files, fetch issues or Projects,
run a model, change trace policy, or modify any quality floor or CI policy.
