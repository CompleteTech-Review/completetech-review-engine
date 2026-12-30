# Repository transfer reconciliation and replay

A signed GitHub `repository` delivery with action `transferred` is a trigger to
reconcile an existing installation binding. Its repository ID identifies the
delivery, but the operator does not use the event to infer a destination tenant
or directly remove a binding. It acquires a fresh, complete repository listing
for the already provisioned installation and commits that observation through
the restricted lifecycle store.

The owned service roundtrip exercises this boundary with a signed transfer
delivery for repository `301`. After an earlier removal, the fixture first adds
`301` back so the old installation is bound to both `301` and `302`. The
loopback GitHub server's authoritative listing for the transfer omits `301` and
retains `302`. A synthetic failure on the first listing causes reconciliation
to return unavailable. PostgreSQL inspection confirms both bindings, the
revision and immutable receipt history are unchanged, so failed acquisition
cannot partially remove the transferred repository.

The same signed delivery is then retried. The successful listing removes `301`
from this installation's active bindings and retains `302`; the immutable
receipt records that full observed set and the revision advances once. Replaying
the identical delivery returns the existing receipt at the same revision. The
test also retains the surrounding create, add, remove, suspend, unsuspend,
delete, conflict and rejected-reactivation lifecycle assertions, including exact
loopback request accounting.

This behavior detaches the repository from the old installation only after a
successful reconciliation. It does not provision another tenant, determine a
destination from webhook data, or cancel already running work. Any destination
installation must have its own administrator-provisioned binding and successful
capture. Automatic delivery, durable retries, live GitHub behavior and prompt
revocation remain outside this offline fixture's evidence.
