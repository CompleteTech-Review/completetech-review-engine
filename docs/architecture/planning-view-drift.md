# Local planning view comparison

`python3 scripts/planning_view_drift.py planning/views.yaml inventory.json` compares
the registry with a captured JSON inventory. It uses the same PyYAML dependency as
`scripts/ctr_plan.py` for YAML. It prints a JSON result and exits 0 for `verified`,
1 for `drift` or `unverified`, and 2 for invalid input or a read error.
On exit 2, including for malformed YAML or excessive nesting, the command writes
a diagnostic to stderr and leaves stdout empty.

The inventory is an object with a required boolean `complete` and a `views` array.
Each view has an exact, nonempty `name` and may include observed `layout`, `filter`,
`group_by`, `vertical_group_by`, `sort_by` and `visible_fields` in the registry's
representation. Array order matters. For example:

```json
{
  "complete": false,
  "views": [{ "name": "Program & Hierarchy", "layout": "table" }]
}
```

A collector must set `complete` to true only when it has established that all view
pages were captured. This is a caller assertion, not a proof of provenance,
freshness or pagination. The comparator does not collect data. It compares only
fields declared for each registry view; stage, purpose and date requirements are
registry metadata. Missing settings are `unobserved_fields`, not presumed defaults;
an explicit null is a reported value. Extra views and extra fields are ignored.
Exact names are stable identifiers; renames appear as a missing registry view.

`missing_views` requires a complete inventory without duplicate names.
`divergent_settings` records each observed difference, including its expected and
observed values. Duplicate names anywhere in the capture are listed in
`ambiguous_names` and are not compared. Missing fields, duplicate names or an
incomplete capture yield `unverified`, even if another difference is known. With
complete unambiguous evidence, differences yield `drift`; otherwise a match yields
`verified`. Invalid names and duplicate registry names are rejected. A verified
result applies only to the declared, captured view settings, not to the whole
planning system.

This is an offline comparison. Live REST and GraphQL reads, identity and pagination
qualification, item and relationship comparison, labels, report publication,
repair and read-back remain outside this component. The reconciler owner must
qualify live collection and publication in a disposable environment before claiming
the issue's full acceptance criteria.
