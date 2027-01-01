# Offline release export condition shadow

`compareReleaseExportConditionShadow` compares bounded, normalized ordered
conditional export trees for one exact package subpath and caller supplied
condition profiles. It reports the selected condition paths and target change
only when an after-tree branch uses a newly inserted matching named condition,
the old selected path and target remain in the after tree, and both non-null
targets appear in their respective complete packed-file inventories. A `null`
target is retained as a valid blocked export target. Equal targets and pure
condition reordering do not produce a shadow.

Nested condition objects use property insertion order, and `default` is always
eligible at each level. Wildcard and subpath-pattern keys are unsupported and
make the comparison inconclusive. Inputs are bounded by node count, depth,
condition count, target length, and profile count; invalid normalized data is
rejected. Results are deterministic and have a maximum evidence level of
`static_tool`, which is assigned only for complete inventories without
unsupported patterns.

This internal helper consumes already decoded trees and packed-file inventories.
It does not parse manifests, expand subpath patterns, execute modules, infer an
installed environment, or establish that caller supplied data came from the
claimed revisions. Callers must provide accurate ordered trees, exact subpath,
consumer condition sets, and complete packed-file inventories.
