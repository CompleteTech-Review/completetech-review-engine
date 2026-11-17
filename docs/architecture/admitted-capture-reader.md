# Internal admitted-capture reader

This proposed database-owned reader returns the exact admitted capture document and
row-derived binding only for a currently open review PR, active installation/repository
binding, and `admitted` or `queued` run. Running and terminal runs are not ready.
It is a point-in-time read, not a continuing authorization lease. The tenant must
come from independently authorized server code. The reader checks canonical capture
bytes against the same admission validator, not GitHub origin or auxiliary truth.

The asynchronous factory awaits cleanup if pool initialization fails. The reader owns one pool slot and rejects concurrent work instead of queuing. It
awaits checkout, role check, read-only transaction, commit or rollback and reset
before returning or releasing. A thrown client release has an uncertain effect: the reader never retries it, quarantines the client, rejects later admissions, and does not claim close succeeded. A stalled driver can keep ownership indefinitely;
there is no hard deadline, automatic retry, AbortSignal, or global cleanup claim.
The internal SQL returns only a bounded capture document and bounded row scalars;
plain text is transient and must not be logged. The checked role guard is not a
universal SELECT-only privilege audit. Provision and test the actual role separately.
No migration, context metadata write, new retention policy, or live authorization
is created by this reader.
