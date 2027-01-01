# dbt snapshot source fan-in

`detectDbtSnapshotSourceFanIn` is an internal offline helper in `@ctr/evidence` (not exported from `packages/evidence/src/index.ts`). It detects when a retained dbt snapshot using the same explicit unique key begins drawing rows from multiple physical sources whose independent key-namespace annotations are distinct, while the key is annotated as lacking a source discriminator.

## How it works

1. Validates `before` and `after` manifests, snapshot key configs, source namespace annotations, and requested `snapshotIds` using exact `unique_id` identity rules. Ambiguous identities (duplicates, node/source ID collisions, non-snapshot targets, invalid IDs, or annotations referencing unknown sources/snapshots) throw `Error('invalid dbt snapshot source fan-in input')`.
2. Delegates upstream lineage traversal for snapshots retained in both revisions to `projectDbtModelLineage` by projecting verified snapshot nodes to `resource_type: 'model'` for traversal only.
3. Collapses multiple routes to the same physical source to one deterministic witness path (lexicographically smallest `node_ids`).
4. Suppresses findings for a snapshot when either side has a lineage diagnostic (`unresolved-node`, `cycle`, `incomplete-input`, `traversal-limit`) or a missing annotation (`incomplete-annotation`: missing snapshot config, missing `key_has_source_discriminator`, or missing `key_namespace` on a reachable source).
5. Emits a `potential-key-namespace-overlap` finding only when:
   - the snapshot is retained across both revisions with the same explicit `unique_key`,
   - `after` is annotated `key_has_source_discriminator: false`,
   - `after` reaches at least two distinct `key_namespace` domains, and
   - either `before` had fewer than two domains or `after` introduces a new domain absent from `before`.

All findings, domain lists, source witnesses, and diagnostics are sorted deterministically.

## Input and output limits

| Limit                               | Value  |
| ----------------------------------- | ------ |
| `nodes` + `sources` per side        | 5,000  |
| Directed dependency edges per side  | 20,000 |
| Traversal steps per snapshot / side | 10,000 |
| `snapshots` per side                | 1,000  |
| `snapshotIds`                       | 1,000  |
| `sourceAnnotations` per side        | 5,000  |
| `unique_id` / `source_id` length    | 512    |
| `unique_key` / `key_namespace` len  | 256    |
| Returned `findings`                 | 1,000  |
| `source_witnesses` per finding      | 64     |
| Returned `diagnostics`              | 1,000  |

When output arrays exceed their bounds, `findingsTruncated`, `witnesses_truncated`, or `diagnosticsTruncated` is set to `true`.

## Limits and non-claims

- Every result is capped at `evidenceLevel: 'model_inferred'`.
- Findings report **potential** key-namespace overlap only. They do **not** infer actual duplicate rows, inspect customer data, run dbt, parse SQL, or establish runtime behavior or CI evidence.
- Two paths to the same physical source, multiple sources sharing one `key_namespace`, an unchanged set of already-present domains, a changed `unique_key`, or a newly added source discriminator do not produce findings.
