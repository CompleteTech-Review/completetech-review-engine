# Offline verifier answer continuity

`runDraftVerifierPass` retains its frozen, owned snapshot of answer references and text in the pass result. `runDraftCorrectionReadback` compares the revised answer set with that snapshot before it invokes the second verifier callback. The comparison ignores order but requires the same unique references and exact text, so dropped, added, duplicated, or edited answers are rejected even when all revised requirement sources still resolve.

The snapshot is captured before the first callback runs. Mutations to caller-owned answer objects during that callback cannot change the baseline used by a later readback. Multiple correction readbacks carry the same answer snapshot forward through each verifier pass. Existing revised requirement checks, distinct version and digest bindings, independent verifier checks, and unresolved contradiction handling remain in force.

A genuinely new interview answer changes the verification evidence. It requires a new verification sequence beginning with a new first pass over the complete answer set; it cannot be introduced as part of a correction readback. These helpers remain offline and do not post comments. Returned comments contain fixed text and safe requirement references only, never raw answer text.
