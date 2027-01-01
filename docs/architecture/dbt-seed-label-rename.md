# dbt seed labels after a column rename

`compareDbtSeedLabelRename` compares caller-decoded base and head inventories inside
`@ctr/evidence`. Each inventory supplies seed headers as `columns` on seed nodes,
model dependencies and column edges. The caller also supplies the two lists of
seed column declarations and a list of rename mappings. The caller must establish
trust in each mapping and mark inventory coverage complete only if the headers,
declarations and graph cover the comparison.

## What a finding means

For example, suppose `seed.alpha.s.old` becomes `seed.alpha.s.new` and both
columns feed `model.alpha.m.out` in their respective revisions. If `label_a`
remains declared on `old` alone, the finding lists it in both
`missing_classification_ids` and `stranded_classification_ids`. If the declaration
disappears entirely, only the missing list includes it. A declaration on `new`
preserves that label even if an obsolete copy remains. Labels are exact sets,
so a different label on `new` cannot substitute for `label_a`.

The comparison uses only mappings marked `trusted: true`. It matches exact
seed IDs and column names. The old name must occur only in the base header and
the new name only in the head header of that same seed. Repeated identical
mappings collapse. Conflicting sources or destinations produce
`ambiguous-rename` for each affected pair. Inconsistent headers produce
`header-mismatch`. Neither diagnostic produces a finding for that pair.
Unmapped drops and additions, splits, merges, swaps and cross-seed renames
are unsupported. The helper never pairs columns by position or similarity.

A retained direct consumer has the same model ID, a dependency on the seed and
a resolved edge from the corresponding seed column in **both** revisions.
The model's output column may change. Each finding includes the old and new
names, consumer ID, `base_witness` and head `witness`. Only one-edge witnesses
qualify, so each is shortest. The lexicographically first target column breaks
ties. Duplicate edges collapse. The helper sorts by seed, old name, new name
and consumer, and sorts classification IDs independently. Indirect paths,
exposures and cycles cannot extend a witness.

## Incomplete evidence and limits

- An inventory marked incomplete yields `incomplete-inventory` and withholds
  all findings.
- Missing dependency lists, dangling dependencies or a resolved seed edge
  inconsistent with the model's dependencies yield `incomplete-dependencies`
  for that retained model and side. The comparison excludes that model.
- If any remaining model depends on the seed in both revisions but lacks a
  resolved edge for the specific column on either side, the helper returns
  `incomplete-column-lineage` once for the affected rename. Other supported
  consumers remain visible. Model reachability alone cannot establish column use.

Each revision accepts up to 5,000 nodes, 20,000 header entries, 20,000 dependency
references and 20,000 column edges. A comparison accepts 20,000 mappings and
20,000 total classification declarations before deduplication. IDs and column
names follow the [seed classification flow](dbt-seed-classification-flow.md)
syntax and 512-character limit. Malformed records, duplicate node IDs, duplicate
header names or dependency references, and invalid resolved endpoints are
rejected. Declarations must identify an existing seed and can name absent
columns so that obsolete declarations remain observable.

The evidence level is `model_inferred` and describes supplied metadata only.
The helper performs no I/O, reads no seed rows, parses no SQL and runs no dbt
or CI jobs. It cannot verify the caller's correspondence, prove data movement,
infer classifications, or decide governance policy. It has no package entry
point or runtime integration.
