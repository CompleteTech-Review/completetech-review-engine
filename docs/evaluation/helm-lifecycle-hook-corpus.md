# Helm lifecycle hook corpus v1

`fixtures/evaluation/helm-lifecycle-hook-corpus-v1/corpus.json` is a fixed,
offline replay corpus for `findHelmContainerPortReferenceRegressions`. Its seeded
revision renames a port without changing its hook, changes another resolved hook
to an absent destination, and includes same-named `Deployment/api` workloads in
blue and green namespaces. The clean revision preserves an already unresolved
hook and reorders documents and containers. A corrected revision updates the
broken hook references.

Each case has fixed before and after revision IDs and independently recorded
finding labels. The replay compares workload, namespace, container, hook, port
name, template path, and document index one to one. Extra, missing, duplicate,
or location-perturbed labels fail. A deliberate document-index perturbation is
checked against the same matcher. The seeded case is also replayed with reversed
template, document, container, and port ordering.

The conclusive local replay scores **precision 1.00** and **recall 1.00** (two
true positives, zero false positives, zero false negatives). One incomplete
render is reported as unscored and excluded from both denominators. These
measurements cover only the authored normalized fixtures and helper; they do not
measure Helm rendering, live charts, probes, or cluster behavior.

Replay with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/helm-lifecycle-hook-corpus.test.ts --maxWorkers=1
```

No production code, companion data, quality floor, or CI policy is changed.
