# Planner repository inventory reader continuity

Each `readRepositoryInventory` call captures and binds its label, issue,
milestone and issue-type page readers before starting collection. All pages in
that call use the same four method implementations, even if a source refresh
replaces methods while pages are in flight. Binding preserves the source as
`this`, and each page receives the caller's `AbortSignal`.

The four streams still collect concurrently and independently. Their combined
result includes labels, issues and milestones in `InventorySnapshot.objects`,
with issue types alongside as reference data; callers can pass the snapshot to
`planObjectDiff` for create, update and no-op decisions. Pagination limits,
cancellation checks, repository validation and duplicate rejection are
unchanged. Project inventory reads and writes are outside this contract.

Capturing method references provides per-call method-set continuity. It does
not make the remote repository an atomic snapshot: source implementations still
control their page contents and freshness, and callers remain responsible for
authorization, visibility and normalized object data. This module performs no
transport or writes.
