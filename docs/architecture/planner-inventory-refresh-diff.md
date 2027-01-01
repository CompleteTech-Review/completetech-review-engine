# Offline planner inventory refresh comparison

`comparePlannerInventoryRefresh` reads a complete repository inventory twice
through the injected `RepositoryInventorySource`. It captures the approved
ordered key and digest list once, then runs `planObjectDiff` against both
snapshots. The result contains both previews and the entries whose proposed
operation changed, in approved key order. A changed operation includes create,
no-op or update transitions and a different observed ID, even when the digest
and action stay the same.

Issue types remain in a separate `referenceIssueTypes` result and never enter
the object diff. Other unrelated inventory additions are ignored by the
approved-plan preview. A repository mismatch or failure to complete either
read rejects the comparison, so callers do not receive the first preview as a
successful refresh result when the second read fails.

This is an offline comparison of two sequential reads. Repository changes can
occur between or during those reads, so the comparison cannot establish an
atomic snapshot or prove that the reported changes happened in a particular
order. It performs no approval check, writes or API transport; callers must
establish authorization and decide what to do with the comparison.
