# Helm duplicate resource identity corpus v1

[`packages/evidence/test/fixtures/evaluation/helm-duplicate-identity-corpus-v1/corpus.json`](../../packages/evidence/test/fixtures/evaluation/helm-duplicate-identity-corpus-v1/corpus.json) contains fixed, fictional render revisions with labels written independently from `findHelmDuplicateResources` output. The seeded revision has repeated resources in one multi-document template and a conflicting declaration from a second template. Its three-location `app-settings` label ensures a third copy cannot be lost by pairwise matching. It also covers equal names in different namespaces and duplicates whose namespace is omitted. The corrected revision removes the collisions; an independent clean revision reorders document indexes and checks that omitted namespace remains distinct from explicit `default`. No Helm command is run.

Replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-duplicate-identity-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test matches each group one to one by API version, kind, namespace, name and the full sorted set of template/document locations. The corpus replay measures 3 true positives, 0 false positives and 0 misses: precision is 3 / 3 = 1 and recall is 3 / 3 = 1. Perturbing one expected identity yields 2 true positives, 1 false positive and 1 miss (precision and recall 2 / 3). The incomplete revision is unscored because its render cannot establish duplicate absence.

This small local replay measures only the offline helper on normalized synthetic render inventories. It does not measure Helm rendering, live charts, representative review quality or a specialist agent. These results set no quality floor or CI policy; both remain open for their owners.
