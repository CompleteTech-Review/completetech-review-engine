# SpecTrace requirement-link baseline corpus v1

The six fictional cases in `fixtures/evaluation/spec-trace-baseline-v1/` provide
independent literal labels for `correlateRequirementTraceLinks`. They cover dropped
links across issue and Project requirement targets, a renamed requirement, corrected
links on a clean head, equal issue numbers in different repositories, duplicate
references, competing target records and an incomplete capture. Expected labels are
authored in the fixtures and are not generated from helper output.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/spec-trace-baseline-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test runs the real helper on every case and matches complete result records one
to one within each case. It rejects extra records, missed labels, missing or
unexpected case files, and duplicate case IDs. A changed label produces a false
positive and a miss; duplicate actual results cannot consume a label more than once.
The corpus reports precision and recall separately for resolved links, ambiguity,
confirmed missing links and unknown coverage. The expected measured counts are 4/4
resolved, 1/1 ambiguous, 3/3 confirmed missing and 1/1 unknown coverage; each group
has precision 1.0 and recall 1.0 (zero false positives and misses).

These synthetic scores measure only this helper's correlation behavior on the
listed inputs. A resolved link is model-inferred traceability and does not prove
that a requirement was fulfilled, that implementation or tests exist, or that
acceptance criteria passed. The corpus does not assess scenario extraction,
authorization, input provenance, real repositories or Projects, model quality,
the companion evaluation repository, or any per-agent quality floor. It adds no
production gate or CI policy.
