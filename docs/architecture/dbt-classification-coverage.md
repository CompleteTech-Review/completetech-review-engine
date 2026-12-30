# dbt classification coverage

`projectDbtClassificationCoverage` is an internal evidence helper layered on
`projectDbtModelLineage`. The caller supplies one inventory ID, decoded dbt
records and changed model IDs, required labels keyed by source ID, and observed
labels keyed by model ID. Both label inputs must be scoped to the same inventory;
model and source identities use dbt unique IDs.

For each changed model, the helper unions required labels from sources reachable
on resolved lineage paths. A missing label includes the sorted IDs of every
contributing source, including when multiple sources require the same label.
Labels are limited to 100 per record and 128 characters each, with 20,000 total
labels and 5,000 label records. IDs follow the lineage projection's bounded ID
syntax. Duplicate records or labels and cross-inventory metadata are rejected.

The lineage projection's cycle, unresolved-node, incomplete-input and
traversal-limit diagnostics are preserved. Any such diagnostic for a model
prevents `clean` from being true, even if resolved paths satisfy all known
obligations. Missing observed metadata adds `unknown-model-metadata` and also
prevents clean coverage. An empty observed label list is known metadata with no
labels; an absent record is unknown. Coverage and diagnostics remain
`model_inferred` because they describe supplied records only.

The caller owns classification policy and the correctness and authorization of
both supplied label sets. This helper does not inspect SQL, execute dbt, inspect
personal data, select classifications, or make retention or deletion decisions.
