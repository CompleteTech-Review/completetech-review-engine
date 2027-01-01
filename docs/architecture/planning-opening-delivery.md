# Planning opening delivery

`deliverPlanningOpening` reads the session from the interview model using the full
`tenantId`, `repositoryId`, and `sessionKey` scope. It combines the established
scope renderer with the ADR 0006 planning quote renderer, using the same session
snapshot and explicitly supplied whole minutes. The displayed round limit remains a
separate interview constraint; it is not used to calculate duration or planning
units. Existing answer and specialist text protections remain in the scope renderer.

The injected `PlanningOpeningRecorder` provides a local, offline delivery boundary.
It first reads under all three scope fields. An identical opening is reported as
`reused`; a different existing comment is `unresolved` and is never overwritten.
When no opening exists, it attempts one create and reads again. A matching readback
is `delivered`, including when the create acknowledgment was lost. A different
readback or unavailable verification is `unresolved`; the operation does not retry
a potentially completed write.

This helper does not connect to GitHub, perform write authorization, create a
session, resolve a specialist policy, or charge planning units. A production adapter
must implement the recorder with approved access and suitable comment lookup
semantics. GitHub delivery and readback remain unproven here.
