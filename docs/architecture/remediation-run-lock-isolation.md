# Remediation run lock isolation

`executeRemediationCycles` keys its lock and history by both run ID and node ID.
This offline replay checks the case where two runs use the same remediation node
ID at the same time, one run resolves on its first verification, and the sibling
reaches a tighter two-cycle cap unresolved.

The deterministic in-memory store clones records at append, list and replay
boundaries and serializes operations by the pair `(runId, nodeId)`. The first
run's cycle 1 verifier is held on a deferred promise. While it is held, the
sibling run verifies cycles 1 and 2 and returns incomplete at its configured
cap. A second caller for the first run is then queued on the same key, canceled,
and left to acquire the lock after the first verifier is released. It observes
cancellation before reading or verifying, so it cannot add another cycle.

The replay inputs are the records exported from both runs after those operations.
The resolved history contains only cycle 1 with
`evidence/resolved-run/cycle-1`; the exhausted history contains contiguous
cycles 1 and 2 with their corresponding `evidence/exhausted-run/cycle-N`
references and unresolved outcomes. Each history is copied into its own fresh
store and executed with the original node and cap. Expected observations are a
resolved result at cycle 1 for the first run, an incomplete result at cycle 2
for the sibling, no verifier calls during either replay, and exact equality of
the copied histories after replay. This also checks that a resolved record in
one run neither suppresses nor extends the other run's history.

The Vitest test uses deferred promises rather than timers or Temporal. It proves
the executor and this in-memory store's behavior under the arranged interleaving;
it does not prove durable cross-worker locking, storage atomicity or crash
recovery, workflow cancellation delivery, authorization, or production budget
and timeout enforcement. Those remain responsibilities of the production store
and workflow integration.
