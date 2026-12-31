# Helm Service traffic locality corpus v1

The fixed synthetic corpus in
`fixtures/evaluation/service-locality-corpus-v1/corpus.json` replays the existing
offline `inspectHelmServiceTrafficLocality` helper with rendered resource identities,
explicit selectors and labels, and finite allowed-node sets. Its seeded Local-policy
case selects two workloads: one shares a node with the client and is correctly quiet,
while the other has disjoint nodes and is labeled as a conflict. Expected labels were
authored separately from replay output and identify the Service, client, and selected
workload by template path and document index.

Replay from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/service-locality-corpus.test.ts --maxWorkers=1
```

The replay also covers a Cluster-policy control, a selector label mismatch, an
identically named workload in another namespace, and resources that inherit the
effective namespace. It matches observations to expected tuples one to one; a
deliberately perturbed tuple is counted as both a false positive and a miss. The
fully specified corpus result is 2 true positives, 0 false positives, 0 misses,
precision 1, and recall 1. Two placement-unknown situations are listed separately
as unavailable and do not affect those clean counts.

This deterministic fixture measures only static conflicts implied by the supplied
render inventory and placement sets. `static_tool` evidence does not establish
Kubernetes endpoint state, actual traffic failure, scheduler behavior, or live
cluster outcomes. The corpus is not a representative quality estimate and sets no
quality floor or regression gate. No production code is changed.
