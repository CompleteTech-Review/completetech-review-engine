# Autoscaler target inventory corpus v1

This synthetic replay independently labels decoded `autoscaling/v2`
HorizontalPodAutoscaler manifests against caller-supplied inventory. The same
three HPA declarations and source locations are replayed across five inventory
states: complete matches with supported, unsupported, and unspecified scale
support; incomplete coverage with namespace and API-version mismatches; a
confirmed missing worker target; that target restored; and a duplicate web
identity beside an unrelated absent ledger target.

Expected observations are matched one to one by case, file, line, code, and
scale support. The replay reports precision and recall; a changed expected code
creates both a false positive and a miss, and duplicate observations add a
false positive. Confirmed absence (`target-absent`), duplicate conflict
(`inventory-conflict`), and uncertain coverage (`coverage-unknown`) have
separate labels. Every emitted observation is checked against its case's head,
cluster scope, source line, and `model_inferred` evidence ceiling. Head and
cluster mismatches are separately required to throw before scoring.

Run locally from the repository root:

```bash
pnpm --filter @ctr/review exec vitest run test/autoscaler-target-inventory-corpus.test.ts --maxWorkers=1
```

This is a small fictional, offline corpus, not a measurement of production
accuracy. It exercises only already decoded manifests and caller-provided
inventory. It does not parse YAML, establish that inventory is truthful or
current, connect to Kubernetes, or prove runtime scaling. In a complete
inventory containing any duplicate identity, the current comparator treats an
unmatched target as `coverage-unknown`; the conflict case records that behavior
for the unrelated absent ledger target.
