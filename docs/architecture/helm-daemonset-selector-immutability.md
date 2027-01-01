# Helm DaemonSet selector immutability

`compareHelmDaemonSetSelectorImmutability` compares explicit selector observations
bound to resources in two `projectHelmRenderInventory` outputs. Only retained
`apps/v1` DaemonSets are compared, using kind, namespace, and name as identity.
Template paths and document indexes are retained as source references in findings,
but do not affect identity. A namespace move therefore has no retained match.

Selectors are canonicalized by sorting label keys, expression requirements, and
the values within each expression. Operators, keys, and distinct repeated
requirements remain part of the comparison. A changed selector is emitted in its
own `changes` collection with before and after source references. Missing selector
observations, duplicate identities, and unavailable renders are surfaced in
`unassessed`, `duplicates`, and `diagnostics`, respectively.

The check uses only normalized local render inventories and caller-supplied
observations. It does not execute Helm, access a cluster, infer rollout impact,
or establish deployed state. Findings have a `static_tool` evidence ceiling.
The versioned synthetic fixture measures local precision and recall in its test;
uncertainty is tracked separately. External evaluation floors remain open for an
owner decision and external replay.
