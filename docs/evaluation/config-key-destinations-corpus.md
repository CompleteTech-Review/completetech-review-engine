# Helm ConfigMap key-to-path destinations corpus v1

This local synthetic corpus evaluates `checkHelmConfigKeyPathConflicts` through
its existing internal entry point against hand-labeled normalized chart render
inputs. The corpus contains three defect cases and three clean cases:

- `direct-volume-conflict`: two distinct keys in one direct `configMap` volume
  mapped to the same relative path `app.conf`.
- `sibling-workload-isolation`: a conflict on Deployment `api` paired with a
  sibling Deployment `worker` mapping one key to the same volume name and path.
- `projected-source-conflict`: two distinct keys in a single ordered source
  inside a `projected` volume mapped to `runtime.json`.
- `separate-directories-clean`: identical filenames in separate directories
  (`dir-a/app.conf` and `dir-b/app.conf`).
- `repeated-identical-mapping-clean`: the same key mapped twice to the same
  relative path in one source.
- `separate-volumes-same-workload-clean`: the same relative path mapped inside
  two distinct volumes on one workload.

Scoring compares exact matches within each PR using the PR ID, finding code,
scope, workload identity (`apiVersion`, `kind`, `namespace`, `name`,
`templatePath`, `documentIndex`), volume name, volume kind, relative path,
ordered conflict entries (`sourceKind`, `sourceIndex`, `configMapName`, `key`,
`optional`) and evidence level. A match reported against a sibling resource,
volume or path earns no credit.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/config-key-destinations-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 3 true positives, 0 false positives, 0 misses,
precision 1.00 and recall 1.00. The test asserts the full case inventory and
complete expected results, then checks that injecting a duplicate lowers
precision to 0.75 (recall 1.00), dropping a true result lowers recall to 0.67
(2/3, precision 1.00), combining both lowers precision and recall to 0.67 (2/3),
and relocating the `sibling-workload-isolation` finding to sibling Deployment
`worker` lowers both precision and recall to 0.67 (2/3).

This measures only exact conflict output for this small synthetic normalized
corpus. It does not execute Helm, read ConfigMap values or Secrets, inspect
cluster state, verify projected-source runtime precedence, or establish a
quality floor or regression gate. Production code, external evaluation corpora,
and owner-set floors remain unchanged.
