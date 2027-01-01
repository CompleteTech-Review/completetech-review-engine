# Ingress destination conflicts corpus v1

This local synthetic corpus calls `inspectHelmIngressRouteCollisions` through its
existing internal module entry point. Four versioned cases cover named and numeric
Ingress ports resolving to the same Service destination alongside a distinct
backend, different Ingress classes, sibling namespaces, and a preexisting collision
that gains a new competitor. Expected records independently name both conflicting
backend destinations and both rendered template paths and document indexes.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/ingress-destination-conflicts-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run matches 4 collision witnesses with 0 false positives and 0 misses:
precision 1.00 and recall 1.00. It compares each case's complete output, scores
case-scoped witness records one-to-one, and changes one source-location witness in
a negative control, which yields 1 false positive and 1 miss (precision 0.50,
recall 0.50). Duplicate outputs cannot earn repeated credit because each expected
record is consumed at most once.

The corpus measures this detector against a small synthetic set of normalized
inventories. It does not test Helm decoding, real charts, Kubernetes controllers,
runtime routing, external corpora, or a production quality threshold. The owner-set
floors and external evaluation remain unchanged.
