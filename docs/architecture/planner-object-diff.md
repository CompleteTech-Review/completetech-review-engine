# Offline planner object diff

`planObjectDiff` compares an already approved, ordered list of stable keys and
expected content digests with a caller-supplied inventory snapshot. It supports
labels, milestones, issues, sub-issue edges and blocked-by edges. Keys are opaque,
case-sensitive strings with the corresponding `label:`, `milestone:`, `issue:`,
`sub_issue:` or `blocked_by:` prefix. The suffix must contain a non-whitespace
character. All whitespace in the suffix counts toward key identity.
Callers must use the same stable key and
digest scheme on both sides; titles are never used for matching. Digests are
opaque nonempty strings, so canonicalization, hashing and collision resistance
are the caller's responsibility.

The caller supplies the repository identity independently and asserts the
snapshot is complete with `complete: true`. The function rejects a different
repository, incomplete inventory, malformed values, duplicate keys or duplicate
observed IDs, including duplicates on unrelated inventory objects. It cannot
verify the truth of the completeness assertion, freshness, approval, ordering,
or repository identity. The caller must establish those properties and include
all relevant objects in the snapshot. The approved list must be nonempty and in
dependency order; the result preserves that order. An absent key is a create;
a matching digest is a no-op; a different digest is an update. Updates and
no-ops carry the observed ID, while every entry carries the expected digest.
Extra inventory objects are left alone. The function makes no external calls and
changes neither input.

The entries use the shape described in [the receipt contract](planner-write-receipt.md).
The existing receipt implementation is a test-only reference model whose key type
currently lists label, issue and blocked-by keys but not milestone or sub-issue
keys; integrating those kinds requires extending that model downstream. This
diff does not perform readback, produce a finalized receipt, authorize writes,
read GitHub, or plan issue types, Project fields or views. A live writer must
revalidate its inputs and resolve concurrent changes before acting.
