# Synthetic multi-specialist dispatch parity

`multi-specialist-dispatch-parity.test.ts` exercises the offline M1 path with a
parallel branch, two scanner-specialist handlers pinned to different manifest
revisions, and one shared finish handler. The two synthetic findings share a
source location but retain distinct identities and evidence levels. The finish
normalizes the combined findings, applies `computeAgentDecision`, and maps its
outcome to the check conclusion; the test compares that result with direct calls
to the same mock specialists.

The suite also resolves the specialists in reverse completion order, resumes a
ledger with one specialist already complete, and verifies that a failed sibling
prevents the shared finish from running. The resume case checks that the saved
handler is skipped and both findings and ledger records appear once.

This is synthetic, in-process evidence for the current dispatcher and its
handlers. It does not run the production M1 runner, real scanners or models,
persisted ledgers, GitHub, or Temporal. It establishes no Temporal equivalence,
durability, operational concurrency, or live policy result. The current runner
remains in place; any migration or equivalence claim needs separate corpus and
runtime evidence.
