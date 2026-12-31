# M4 approval through readback rehearsal

The focused local Vitest case composes `decidePlannerApproval`,
`driveProjectPartialWriteReceipt`, and `renderReceiptProjectViewBindingComment`.
It holds the approval audit promise open and confirms that no write is dispatched
until the decision returns its successful, audited binding. That binding alone is
then passed to the paced writer for a mixed plan containing one milestone, two
issues, a sub-issue edge, and a blocked-by edge. The test checks the exact write
order, pacing deadlines, persisted evidence, complete receipt, issue numbers,
readiness, Project identity, and first-view identity before accepting the rendered
success comment.

Denied write permission, failed audit persistence, and a stale current draft all
produce no write and no success comment. A mismatched view observation is rejected
even when the write receipt and other readbacks agree; no comment is recorded for
that rejected observation.

The test-only wiring is explicit: in-memory object and evidence maps stand in for
the repository and durable evidence store; injected clock, permission snapshot,
audit recorder, issue-number observations, readiness observations, Project
inventory, and URL readbacks are synthetic local fixtures. The comment array
represents the caller deciding whether to post a successfully rendered string;
the renderer itself does not post comments.

Run the focused test with:

```sh
pnpm --filter @ctr/planner exec vitest run test/approval-through-readback.test.ts --maxWorkers=1
```

This rehearsal establishes local orchestration behavior and the tested refusal
paths. It does not certify a live sandbox, live GitHub permissions, durable audit
or evidence storage, real Project and issue readbacks, or authorize writes. The
M4 sandbox acceptance and owner/security review remain open.
