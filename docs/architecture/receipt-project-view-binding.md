# Receipt Project and first-view URL binding

`renderReceiptProjectViewBindingComment` composes the Project and first-view
URL readbacks with the existing offline receipt chain. It requires the approved
binding to match the receipt binding, checks each URL observation against that
binding and the expected Project ID, and takes URLs only from those observations.

The complete `ProjectInventory` must carry the expected Project ID. The approved
first-view name must identify exactly one inventory view, and every first-view
URL observation must carry that view's stable ID and name. Inventory order and
additional views do not affect resolution. Missing or ambiguous views, stale
bindings, mismatched Projects, mismatched view IDs, and conflicting URL
observations are rejected before rendering. The existing receipt renderer
continues to validate HTTPS link safety, readback completeness, approved counts,
issue numbers, and readiness.

This is an offline helper. It does not construct a GitHub URL, fetch views, post
comments, or authenticate caller-provided readbacks. A caller must establish
that observations came from trusted reads for the approved binding and draft.
