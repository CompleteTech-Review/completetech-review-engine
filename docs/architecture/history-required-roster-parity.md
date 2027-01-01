# Required roster parity for result history

`readBoundResultHistory` captures a dense required-agent roster before calling
the fixture reader. `projectResultHistory` uses the same indexed roster
validator, so custom array iterators cannot hide required agents between the
bound read and the conclusion. Both paths accept 1–256 unique valid agent IDs;
sparse, duplicate, invalid, and oversized rosters are rejected. The bound
reader returns an unavailable `scope_mismatch` result before the fixture read
for an invalid roster.

Captured roster entries remain fixed while an asynchronous fixture read is
pending. A stale success remains visible as stale history and cannot satisfy a
missing current specialist, leaving the conclusion incomplete. Existing head
rechecks and outcome precedence remain in place. This is an offline
request-snapshot guarantee and adds no persistence, UI, or authorization
behavior.
