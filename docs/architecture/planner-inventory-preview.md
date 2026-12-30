# Planner inventory preview

`previewPlannerInventory` composes the bounded repository and Project inventory readers with the
offline repository diff and Project additions planner. It returns one preview bound to the supplied
repository, Project ID, and draft revision. Repository issue types remain references; they are
reported as observed IDs and names and are never treated as planned objects.

The repository summary counts proposed creates, updates, and no-ops. The Project summary reports
field creation, missing option creation, field type conflicts, new views, and existing views that
will be preserved. A preserved view is identified by its existing name and ID; its settings are not
rewritten. The helper does not write repository objects or Project fields, options, or views. Its
result is a proposal, not a write receipt or verified readback.

The caller must provide the approved ordered draft, ensure its revision is the one currently
approved, select the repository and Project belonging to that draft, and supply trusted local
inventory adapters. The readers enforce complete bounded pagination and reject stream failures,
malformed pages, and repository, Project, or field identity mismatches. These checks bind returned
data to requested identities; they do not establish authorization, approval, repository ownership,
or freshness beyond the inventory read that produced the preview. A later preview rereads both
inventories and may therefore produce different proposals.
