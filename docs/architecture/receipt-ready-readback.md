# Receipt readiness from verified readback

`renderReceiptReadyReadbackComment` composes the offline `calculatePlanTriage`,
`projectPartialWriteReceipt` and existing verified receipt comment renderer. It
projects the full ordered plan first and derives the issue identities from its
verified objects. Triage keys, readiness observation keys and verified issue keys
must have exact coverage. Each readiness observation carries the same receipt
binding as the draft and the verified issue object's readback ID; its readiness
must agree with the corresponding triage item. This rejects observations from a
different draft, observations tied to stale object identities, duplicate or
missing rows, and stale per-issue readiness even when the aggregate ready count
would be unchanged.

Only `issue:` objects participate in readiness coverage and the ready total.
Labels, milestones and relationship edges remain represented by the existing
verified receipt renderer's counts. That renderer still validates approved
counts, issue number coverage and ranges, full readback, safe links, and create,
update and unchanged reuse totals.

This is an offline composition. The caller must authenticate approval and
observations and establish that supplied triage and evidence are current for the
approved draft. The helper performs no GitHub reads or writes, does not post a
comment, and does not grant approval. Live authorization and posting remain
outside this slice.
