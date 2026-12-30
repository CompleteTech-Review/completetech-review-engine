# Offline planner approval controls

`normalizePlannerApprovalGesture` and `decidePlannerApprovalFromControl` are
internal offline helpers that normalize the two planner approval gestures into a
bound `ReceiptBinding` for `decidePlannerApproval`.

Supported gestures:

- `/approve-plan <version> <digest>` parsed strictly with `parsePlannerCommand`.
  Only `approve_preview` results are accepted; `/write`, `/answer`, indented
  code examples, trailing text, invalid versions and non-hex digests are
  rejected.
- A fresh unchecked-to-checked transition on the designated `- [ ] <label>` line
  of an independently verified planner-owned draft comment. Both `x` and `X` are
  accepted in the target checkbox position.

For checkbox gestures, the registered comment must match the gesture's
repository, session, comment identity and planner author identity. The
designated control label must appear exactly once at column 0 in the registered
unchecked body. `previousBody` must equal the registered unchecked body and
`observedBody` must differ only at the single checkbox mark character. Any prose
change, multiple checked controls, repeated checked state or unchanged body is
rejected before calling `decidePlannerApproval`.

Normalized requests bind repository, session, version and digest and are passed
to `decidePlannerApproval`, which checks exact equality with `currentBinding`,
verifies same-actor write permission via `isLiveWritePermission`, and persists
an audit record before issuing an approval.

These helpers remain internal and offline. They do not change the dry-run
preview command, register a webhook, post GitHub comments or enable planner
writes. Production webhook verification, durable comment registration and any
post-approval write workflow remain open.
