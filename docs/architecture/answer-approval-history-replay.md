# Offline answer revision and approval replay

The answer approval history test composes two existing offline helpers. It begins
with an owned version history whose canonical JSON and SHA-256 seal validate, then
uses `reviseDraftFromAnswer` to append a version from a fictional accepted answer.
The resulting version number and digest form the `ReceiptBinding` passed to
`decidePlannerApproval`. A recording audit function captures the permission
snapshot and the decision before an approval is returned.

A second fictional accepted answer appends another sealed version. Replaying the
first approval binding against that new current binding is denied and audited.
The checks also deny a matching version number with a different digest and an old
version number paired with the current digest. A newly requested approval for the
exact current version and digest succeeds when the same actor has write permission.
Duplicate delivery of the second answer returns the same history, audit failure
returns no approval, and the first version's canonical JSON remains unchanged.

Answer history records draft state and preserves prior seals. It does not grant
write authority. Approval records permission for one exact repository, session,
version and digest; it does not publish a plan or enable an external write. The
test is an offline model check with fictional identifiers, not evidence of live
permission lookup, durable audit storage, endpoint behavior or GitHub writes.
