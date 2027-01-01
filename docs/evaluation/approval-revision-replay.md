# Approval revision replay

`packages/planner/test/approval-revision-replay.test.ts` composes the fixed command
parser, live write permission helper, `decidePlannerApproval`, and the real
`reviseDraftFromAnswer` utility in a local in-memory scenario. It captures the
repository, session, version, and digest requested by the first approval command,
then accepts an issue author's answer and creates a new draft version and digest.

Replaying the old version is denied, as is pairing the old digest with the new
version. Both denials are audited. The issue author can answer while holding only
read permission, but that same permission cannot approve. A failed audit returns
an unavailable decision and no approval. Reusing the session identifier in a
different repository is denied. Only a writer presenting the exact current
repository, session, version, and digest receives an approval decision. The
scenario keeps all state in memory and leaves `plannerWrites` disabled; the
approval decision authorizes a dry run only.

Focused command:

```sh
pnpm --filter @ctr/planner exec vitest run test/approval-revision-replay.test.ts --maxWorkers=1
```

Result: 1 test file and 1 test passed. The replay demonstrates that approval of
one draft revision does not carry over to a revised version, and that version and
digest must match together within the repository scope.
