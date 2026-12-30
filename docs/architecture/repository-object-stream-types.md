# Repository inventory object stream type validation

`readRepositoryInventory` validates each page row against the stream that
returned it instead of checking key prefixes after concatenating labels, issues
and milestones.

- Rows from `readLabels` must carry keys matching `label:` followed by a
  non-whitespace character.
- Rows from `readIssues` must carry keys matching `issue:` followed by a
  non-whitespace character.
- Rows from `readMilestones` must carry keys matching `milestone:` followed by a
  non-whitespace character.
- Rows from `readIssueTypes` must carry valid non-empty, trimmed `id` and `name`
  strings (at most 256 characters) and remain separate from diffable objects.

Validation runs inside `collectPages` before the next cursor page is fetched.
Each validated row is copied into a detached plain object from its scalar
properties (`key`, `digest`, `id` for diffable objects; `id`, `name` for issue
types) so a source that reuses or mutates page or node objects between pages or
after resolution cannot alter previously collected rows.

After all four streams complete, global duplicate checks still reject any
duplicate diffable object key or duplicate object ID across streams, and issue
type validation still rejects duplicate issue type IDs independently. Existing
pagination limits (default 100 pages, max 500 pages, max 500 nodes per stream),
cancellation checks and repository identity checks are unchanged.

This contract is strictly offline: it performs no approval handling, live API
reads, or remote writes. Callers remain responsible for authorization,
freshness, and supplying normalized keys, digests and remote IDs before passing
the resulting `RepositoryInventorySnapshot` to `planObjectDiff`.
