# dbt source-column test loss

`compareDbtSourceTestLoss` compares caller-decoded dbt node and source inventories for explicit changed model IDs. It delegates source path projection, graph validation, and traversal bounds to `projectDbtModelLineage`. A finding is scoped by the exact source `unique_id` and `test_metadata.kwargs.column_name`; same-named columns in different packages stay separate. Model-level tests do not count as source-column coverage.

Enabled test identity is normalized from the test package, generic test name, and arguments. Object keys and array values are sorted for deterministic matching, and the source ID and column are the outer join key. This permits an equivalent test under a regenerated dbt test ID to preserve coverage. An absent identity is reported as deleted; the same identity present only as disabled is reported as disabled. Equivalent active IDs are returned separately.

Each retained changed model includes deterministic source path witnesses from the supplied lineage. A finding is suppressed when either test inventory is explicitly incomplete or lineage diagnostics make source reachability uncertain. Missing test dependencies and malformed source-column test metadata add `incomplete-input` diagnostics. Inputs and graph traversal use `projectDbtModelLineage` bounds; output is limited by those bounded input and path inventories and is sorted deterministically.

All paths, losses, and diagnostics are `model_inferred` evidence. The helper is offline and internal to `@ctr/evidence`; it does not run dbt, inspect SQL or rows, or claim that tests ran or data failed validation. The caller must provide decoded inventories and mark `testsComplete` false when test extraction is partial.
