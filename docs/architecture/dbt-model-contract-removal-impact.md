# dbt model contract removal impact

`compareDbtModelContractRemovalImpact` reports one finding per published
exposure and upstream model version when effective contract enforcement
changes from `true` in base to `false` in head. The exposure must be published
and the model enabled and reachable from it in both revisions. The relationship
is reachability between those exact IDs. Intermediate routes can change.
Adding or removing a dependency alone produces no finding. Enforcing a sibling
model's contract does not cancel a loss.

## Input and witness

Callers supply comparable `base` and `head` inventories for the same project and
target. Each contains normalized `nodes` and terminal `sources` with full dbt
`unique_id` values. Preserve package and version suffixes such as
`model.shop.orders.v2`. Put resolved references in `depends_on.nodes`.

- Exposure nodes carry a caller-supplied `published` boolean. Exposures can
  only be downstream endpoints.
- Model nodes carry an explicit `enabled` boolean and the resolved effective
  `contract_enforced` flag when known. Callers resolve defaults and overrides.
- Seed and snapshot nodes can participate in lineage. Only models are
  candidates for contract comparison.

Findings sort by exposure ID then model ID. Each `nodeIds` witness starts at
the exposure and ends at the affected model in head. Breadth-first traversal
visits sorted dependencies and records the first predecessor, selecting the
fewest edges and then the lexicographically first full ID sequence.

## Missing evidence and limits

An empty dependency array is complete. Missing dependency lists, unresolved
references and reachable cycles produce diagnostics naming the exposure and
revision. Any of these on either side suppresses findings for that exposure.
An explicitly disabled model stops its branch and yields `disabled-model`.
An omitted contract flag yields `unknown-contract` for that retained pair
and revision. Other pairs with known flags remain comparable.

The [lineage validator](dbt-model-lineage.md) limits each revision to 5,000
records and 20,000 edges. Malformed records, duplicate IDs or edges and
non-boolean flags are rejected. Across both revisions, the helper allows
100,000 visits to nodes and edges combined, counting shared lineage once
per exposure per revision. Witnesses can contain 100,000 IDs in total.
Exceeding either budget raises a range error and returns no partial result.

All output is `model_inferred` and describes supplied metadata only. This
internal helper does not parse SQL, compare column types, run dbt, access a
warehouse, verify actual enforcement or decide whether enforcement is required.
It adds no package export, sandbox integration or UI behavior.
