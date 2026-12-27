# Pinned workflow reader

Import `readPinnedWorkflow` and the types `PinnedWorkflowSelection` and
`PinnedWorkflow` from `@ctr/db`.

The reader loads a specific immutable version ID under a tenant database
transaction. The caller must authorize the tenant and supply the run's trusted
version ID, template key and expected lowercase digest. It compares the stored
hash to that pin, validates the document and its graph with
`WorkflowDocumentSchema`, checks the document key and version, and compares every
ordered stage's key, type, ordinal and configuration to the document. Dependencies
come from the document. A missing version, wrong pin or inconsistent data rejects;
there is no latest-version fallback. One SQL statement reads version and stages in
the same snapshot. A second statement compares the original document text with its
JavaScript JSON round trip using exact JSONB equality, rejecting numbers that lose
precision during decoding.

The immutable version document defines the template key for a pin. Renaming the
template slug leaves existing pins valid. A caller must keep using the original
document key for that version.

The database stores JSONB and does not establish a canonical byte representation
or verify that `content_hash` is a digest of the document. The trusted admission
writer must verify the original digest against the original bytes under an agreed
canonicalization contract before storing the document and hash. The run admission
and persistence owner must atomically persist the authorized tenant, version ID,
template key and verified digest with the run, and supply that selection on every
read. Neither responsibility is implemented by this reader. Storage permits stages
to be inserted after a version, so writers must insert the version and all stages
atomically and restrict later inserts; a later extra stage makes future reads fail.
A successful read does not establish policy approval or authorize execution.

The existing tables already reject updates and deletes of versions and stages.
They do not themselves pin a run. The interpreter, run selection persistence,
original digest verification, policy validation and runtime activation remain
future integration work.
