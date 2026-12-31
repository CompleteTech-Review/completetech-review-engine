# Cycle edge witness corpus

`cycle-edge-witness-corpus-v1` is a synthetic replay for
`compareImportCycleEdgeAdditions`. The directed labels cover a shortcut added
inside an existing strongly connected component, an acyclic exit from a
component, an edge completed using a pre-existing back edge, and two additions that
create a cycle together. Each label names one added directed edge and its
witness; the replay checks that the witness begins with that reported edge,
closes at its source, and consists entirely of head graph edges.

The replay reverses module and adjacency order and expects the same result.
Labels are matched one to one by directed edge and complete witness. The scored
synthetic population has 4 true positives, no false positives or false
negatives, precision 1, and recall 1. A deliberately wrong target label yields
3 true positives, 1 false positive, and 1 false negative (precision and recall
3/4).

Work budget exhaustion is recorded separately as unavailable: the checker
returns `budget_exceeded` with no partial additions, so that case is not part
of precision or recall. The corpus uses complete synthetic graphs and does not
extract imports or establish graph provenance. It sets no quality floor or
regression gate.

Run the local replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/cycle-edge-witness-corpus.test.ts --maxWorkers=1
```
