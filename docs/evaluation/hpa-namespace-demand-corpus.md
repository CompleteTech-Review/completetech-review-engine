# HPA namespace demand corpus v1

`fixtures/evaluation/hpa-namespace-demand-corpus-v1/corpus.json` contains fixed,
fictional base and head inventories for `compareHpaMinimumCapacityFit`. The replay
uses hand-calculated aggregate CPU millicores and memory bytes and checks the full
finding identity, including each contributing workload and HPA source location.
Cases cover individually fitting workloads whose combined minimum demand crosses
both budgets, exact equality, equivalent decimal and binary quantities, an existing
excess, identical workload names in separate namespaces, and an ambiguous owner in
one namespace alongside complete namespaces. Reversed inventory order must preserve
the findings. A deliberately incorrect contributing workload file must fail the
attribution comparison while leaving the aggregate totals unchanged.

Run from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/hpa-namespace-demand-corpus.test.ts --maxWorkers=1
```

The local replay has 6 true positive finding observations, 0 false positives, and
0 misses: precision is 6/6 (1.00) and recall is 6/6 (1.00). The case containing an
ambiguous HPA owner is kept separate as incomplete for that namespace; its two
complete namespaces still contribute their four scored observations. This is a
small deterministic regression corpus, not a representative quality estimate or a
quality floor. It makes no cluster or scheduling claims and does not modify
production code, external evaluations, or quality gates.
