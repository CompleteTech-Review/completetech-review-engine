# Static ARIA description order drift

`compareAriaDescribedbyOrderDrift` is an internal, offline helper in
`@ctr/evidence`. It compares explicit `ariaDescribedby` strings in two
normalized revisions, `before` and `after`. For example, changing
`hint error` to `error hint` on a retained field changes position 1.
Changing `note hint error` to `note error hint` changes position 2.

## Identity and resolution

Each revision supplies `documents` for the
[relationship target inspector](aria-relationship-targets.md). Each node with
an explicit description list must also supply a stable `sourceId`. All supplied
source IDs must be nonempty, at most 512 characters, free of ASCII controls
and unique within their document and tree scope. The helper pairs owners by
exact document ID, tree scope and source ID across revisions. Locations may
move. Separate scopes can reuse both owner and target IDs.

Both documents must be complete and free of dynamic content. The helper
splits each list on ASCII whitespace and requires each case-sensitive ID to
appear once and resolve to exactly one local target in each revision. It
reports a change only when the two lists have identical membership and
different order. Repeated tokens, ambiguous or dangling targets, unpaired
owners and additions or removals yield no order finding. Existing relationship
checks remain responsible for missing and duplicate targets. Changes to
`aria-labelledby` do not contribute to description order.

Each finding records the one-based `firstChangedPosition`. Its `before` and
`after` witnesses preserve the owner location and every target ID and location
in reference order. Locations contain a repository-relative path, a positive
line and an optional positive column. Findings sort by document, tree scope
and source ID using code unit order, independent of input inventory order.

## Bounds and evidence limits

The inspector validates each revision, including the limits of 200 documents,
20,000 nodes, 20,000 relationship tokens, 100,000 characters per attribute
and 512 per token. The 1,000,000-character aggregate budget also counts source
IDs. Malformed or oversized input rejects the whole comparison with
`invalid normalized input`.

Evidence is limited to Tier 0 `static_tool`. The caller must verify extraction,
stable identities, inventory flags and the binding of locations to each revision.
The helper runs no browser or external tool. It cannot establish a computed
description, a screen reader announcement, a WCAG violation or conformance.
An empty result provides no assurance about accessibility. The helper adds no
public export or blocking decision.
