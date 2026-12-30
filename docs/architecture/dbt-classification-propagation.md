# dbt classification propagation

`evaluateDbtClassificationPropagation` is an offline evidence helper layered on
`projectDbtModelLineage`. The caller supplies decoded dbt nodes and sources,
changed model IDs, caller-authorized source labels, declared model labels, and
explicit propagation rules that map each supported source label to its allowed
downstream labels.

For each changed model and reachable source, the helper keeps one deterministic
witness path (the lexicographically smallest `node_ids` sequence). Outputs are
sorted so reordered nodes, sources, labels, rules, and dependency lists produce
the same result.

Outcomes are separated into three lists:

- `mismatches`: confirmed conflicts where a reachable source has a supported
  label, the changed model has a declared label, and that declared label is not
  listed in the rule's explicit `allowedDownstreamLabels`.
- `gaps`: missing source labels (`missing-source-label`), missing model labels
  (`missing-model-label`), and source labels with no declared rule
  (`unsupported-source-label`).
- `incompleteLineage`: diagnostics returned by `projectDbtModelLineage`
  (`unresolved-node`, `cycle`, `incomplete-input`, and `traversal-limit`).

The helper does not impose a classification hierarchy and does not assume that
intermediate transformations remove restrictions. Duplicate records, duplicate
labels, oversized inputs, and malformed IDs or labels are rejected before
evaluation. All findings carry `evidenceLevel: 'model_inferred'` and contain
only validated identifiers, labels, and diagnostic codes — never SQL or row
values. This helper does not execute dbt or change repository policy.
