# Dispatch finish recovery parity

`apps/worker/test/dispatch-finish-recovery-parity.test.ts` extends the offline
multi-specialist parity evidence through the shared finish boundary. It runs the
real workflow branch and node dispatchers with pinned synthetic specialists,
then JSON-serializes the completed sibling outputs and ledger before resuming
the finish handler. Advisory and blocking finding cases compare normalized
finding identity and attribution, head SHA, evidence level, policy decision,
and dry-run check conclusion with direct execution.

The test makes the second sibling finish first, checks each specialist is called
once, and replays the completed finish from its ledger record without invoking
the handler again. A control with a completed ledger but a missing predecessor
output fails before the finish handler runs, so it cannot yield a successful
review.

This local ledger proves only that the current in-process dispatchers can
resume the synthetic recorded outputs and preserve the tested finish result
across JSON serialization. It does not prove durable atomic persistence,
Temporal behavior, production runner removal, real corpus equivalence, external
corpus selection, or publication. Those remain separate implementation and
owner decisions.
