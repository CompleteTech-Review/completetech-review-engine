# Helm validation coverage corpus v1

The synthetic fixture at
`packages/evidence/test/fixtures/evaluation/helm-validation-coverage-corpus-v1/corpus.json`
replays `compareHelmValidationRegressions` with inventories produced by
`projectHelmRenderInventory` across successive chart revisions. Expected labels
are written independently in the fixture and identify each observation by case,
comparison state, API version, kind, name, namespace, both template source
coordinates, both schema versions, and statuses.

Revision 1 to 2 moves the `apps/v1 Deployment/api` in namespace `blue` from
`templates/legacy.yaml#0` to `templates/services/api.yaml#3`; the full identity
still matches and becomes invalid as the schema version changes from `1.28.0` to
`1.30.0`. `Deployment/worker` in namespace `green` independently changes from
valid to invalid and remains visible as a second invalidation. `ConfigMap/old-bad`
was already invalid and `ConfigMap/repaired` becomes valid, so neither is labeled
as a new regression. Revision 2 to 3 omits validation for the retained `api`
resource: that is unavailable coverage, not a confirmed schema violation.
Revision 3 to 4 supplies clean controls for an unchanged valid resource and an
unchanged prior failure.

## Local replay

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-validation-coverage-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring

Known invalidation and coverage-loss labels are matched one to one using case,
comparison state, full resource identity, source coordinates, schema versions,
and statuses. The confirmed comparison score excludes the unavailable evidence
case, which is checked separately for one `unknown` coverage loss and zero
invalidations. The clean revision pair is also tracked separately.

The replay measured 2 true positives, 0 false positives, and 0 false negatives.
Precision is `2 / 2 = 1` (denominator: 2 results); recall is `2 / 2 = 1`
(denominator: 2 expected labels). There is one clean control case and one
unavailable evidence case. Perturbing the expected `worker` namespace from
`green` to `blue` produces 1 false positive and 1 false negative, with precision
`0 / 1` and recall `0 / 1`.

This is local evidence about normalized synthetic projections and comparator
behavior. It does not run Helm or a cluster, inspect raw manifests or schemas,
authenticate chart or render inputs, or establish deployed state. Model quality
floors and CI gates are unchanged.
