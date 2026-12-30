# InfraSentry offline Helm environment corpus v1

The five synthetic render pairs in
`fixtures/evaluation/helm-environment-corpus-v1/corpus.json` replay decoded Helm
template metadata through `checkHelmEnvReferences` in
`packages/evidence/src/helm-env-references.ts`. The corpus includes only resource
names and key inventories—never values or live cluster calls.

The case set covers:

- `seeded-configmap-key-removed`: removes the required `API_URL` key from
  `ConfigMap/app-config` in namespace `payments` while two containers
  (`checkout-api/server` and `checkout-api/sidecar`) require it, leaves a
  same-named `Secret/app-config` intact, includes a second namespace (`billing`),
  and exercises an optional key reference and an external Secret reference.
- `corrected-configmap-key-restored`: restores `API_URL` to
  `ConfigMap/app-config` in `payments`, producing zero newly missing references.
- `clean-revision`: adds a new ConfigMap key without removing any referenced key
  across both namespaces.
- `incomplete-render`: marks the head render `incomplete` with a missing key and
  asserts that `render-unavailable` prevents establishing loss.
- `incompatible-render-context`: compares `staging-values-v1` against
  `prod-values-v1` with a missing key and asserts that
  `incomparable-render-context` prevents establishing loss.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-environment-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite enforces the exact five stable case IDs, rejects value-bearing fields,
and matches independently authored labels one to one by workload, container,
object kind, object name and key. A changed expected label (`targetKind` flipped
from `ConfigMap` to `Secret`) is asserted to produce one miss and one extra
(precision `0.5`, recall `0.5`). Across the comparable complete cases, the corpus
yields two true positives, zero extras and zero misses (precision `1`, recall
`1`), with the two inconclusive cases recorded as unavailable and excluded from
those rates.

These results cover only five synthetic inputs to `checkHelmEnvReferences`. They
do not represent production model quality, external `completetech-review-evals`
datasets, release thresholds, or CI regression gates. Production code, external
datasets and release thresholds remain unchanged.
