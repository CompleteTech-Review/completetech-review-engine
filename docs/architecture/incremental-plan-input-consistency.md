# Incremental plan input consistency

`planIncrementalReview` validates and schedules work from the same indexed data.
It captures the base and head SHA once, then checks each bounded changes, agents,
agent path scopes and findings array by own numeric index. Sparse arrays are
rejected, and custom array iterators cannot omit or substitute entries. Each
change path, agent identifier and scope, and finding identifier and status is
read once for validation and planning. Every open indexed finding is consequently
scheduled exactly once at the captured head, and a rename continues to select
agents overlapping either its old or new path. Existing ordering and size limits
are preserved.

This is an input consistency guarantee for offline planning. It does not
authenticate the caller's snapshot, establish that its diff or finding set is
complete, execute verification, or replace publication-time head and authorization
checks.
