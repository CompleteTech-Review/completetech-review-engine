# Repository inventory reader

`readRepositoryInventory` collects injected cursor pages for labels, issues,
milestones and issue types. The caller supplies the repository binding and
already normalized keys, IDs and digests for diffable objects. The reader
preserves those values and returns labels, issues and milestones in
`InventorySnapshot.objects`, which can be passed directly to `planObjectDiff`.
Issue types remain separate reference data and do not enter the diff.

Every page carries the same repository identity. Each stream is bounded by a
caller-configurable page limit (100 by default, at most 500) and 500 nodes. A
missing or repeated cursor, malformed page or object, repository mismatch,
cancellation, duplicate diff key or ID, or duplicate issue type ID rejects the
whole read. The reader returns `complete: true` only after all four streams
finish and validate; a rejected read returns no partial snapshot.

The source is injected and this module performs no GitHub transport, permission
checks, normalization, approval or writes. Callers remain responsible for
authorization, visibility, freshness and providing correct normalized keys and
digests. This read does not resolve edges or establish live API response shapes.
