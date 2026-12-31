# Graph pagination evidence contract

`scripts/reconciler_graph_drift.py` compares captured issue relationships with
the approved manifest. A capture can establish that a relationship is absent
only when the relevant inventory and relationship reads have no unresolved
pages.

## Supported capture fields

The required top-level fields remain `complete` (a boolean) and `issues` (a
list). Pagination metadata is optional, so older captures that omit it retain
their existing interpretation. When supplied, top-level `page_info` and
`pagination` values must each be objects. Per-issue `parent_page_info` and
`blocked_by_page_info` follow the same rule. Each page object may use either
`hasNextPage` or `has_next_page`; if both appear, both must be booleans with the
same value. A true value means the read is unfinished. Invalid containers,
nonboolean markers, and conflicting spellings are rejected as invalid input
(CLI exit 2).

Per-issue `parent_complete` and `blocked_by_complete` remain optional booleans.
A false value marks that relationship read incomplete. A true value cannot
override a true has-next marker: that read remains unresolved. Missing optional
pagination fields do not by themselves mark a read incomplete. Existing
omitted relationship fields continue to be reported as `field_omitted`.

## Comparison behavior

An unfinished inventory or relationship read yields `unverified`. Missing
edges for an incomplete source relationship are withheld from the confirmed
missing-edge lists, while complete sibling relationship reads are evaluated
independently. Results and diagnostics are sorted so reordering captured issues
does not change output. Diagnostics contain issue numbers and manifest keys,
never issue body contents.

## Offline limits

This contract validates supplied evidence only. It does not prove that a live
GitHub collector fetched every page or reconcile against live state. Live
collection and reconciliation remain outside this change.

## Focused test

```bash
python3 -B -m unittest scripts/tests/test_graph_pagination_evidence.py
```
