# Merge reuse coordinator capacity

`createMergeGroupReuseCoordinator` keeps one merge-group reporter for the lifetime of
the returned callable. The callable exposes `isFull()` from that same reporter, so
capacity uses the reporter's accounting: 10,000 distinct publication keys per
instance, including writes that are pending or whose outcome is uncertain. Duplicate
keys remain rejected, and creating a new coordinator resets only its in-memory history.

Under the caller's durable exclusive publication lease, check `coordinator.isFull()`
immediately before invoking it. When full, stop admitting work to that instance, let
its pending calls drain, then explicitly create a replacement for the same writer and
dashboard origin. The caller may use the replacement for a separately cleared merge
group while it drains the old coordinator. Scoped, full and unresolved plans do not
call the reporter and therefore do not consume publication capacity.

The capacity signal is advisory outside the lease: concurrent callers can observe
space at the same time. The coordinator does not acquire durable ownership, persist
intent, recover the reporter's local key history, or reconcile writes across
instances. If a publication acknowledgement is uncertain, the caller must preserve
its durable intent and reconcile the prior write before deciding whether any later
attempt is safe. Rotation is explicit; it does not retry a publication. Tree equality
and the existing publication preflight remain required.

Offline capacity tests hold the final available write pending, verify the full state,
exercise an uncertain final acknowledgement and duplicate/new-head requests, and use
a replacement coordinator while the original call drains. They also verify that
scoped, full and unresolved decisions leave capacity available. No live GitHub write
or durable-lease implementation is exercised here; those responsibilities remain
with the trusted caller.
