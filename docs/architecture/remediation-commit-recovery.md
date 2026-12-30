# Remediation commit recovery

`executeRemediationCycles` treats an appended cycle record as the commit point.
If the store commits a record and loses the acknowledgement, the caller can fail
while the cycle is already durable. After a restart, replay must load the record,
validate its run and node binding, and continue at the next cycle. A committed
resolution returns resolved without another verification. A committed unresolved
record at the effective cap returns incomplete without another verification.
Evidence references are part of the committed record and must be preserved on
readback.

`apps/worker/test/remediation-commit-recovery.test.ts` exercises this boundary
with a test-only store backed by a temporary local JSON file. Store calls are
serialized under a per-instance lock. Each restart constructs a fresh store from
the file bytes, so the replay does not depend on the previous instance's memory.
The synthetic verifier keeps the test offline. The cases distinguish a failure
before the file write from an acknowledgement loss after the write, and check
unresolved, resolved and final allowed cycles, tighter caps, evidence references
and rejection of a restored record with a mismatched node configuration.

This fixture demonstrates process-instance replay against local file contents; it
does not establish power-loss durability, filesystem flush guarantees, atomicity
under concurrent processes, multi-host locking, corruption recovery or production
store behavior. The test store's lock serializes only calls sharing that instance.
Production integration still needs a durable transactional store and cross-worker
lock, plus recovery tests against that store. Automatic remediation remains
disabled; this test does not admit work, authorize verification, or enable a
production workflow.
