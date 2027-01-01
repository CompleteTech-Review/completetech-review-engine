# Arbitration replay discrepancy overflow verification

`packages/review/test/arbitration-discrepancy-overflow.test.ts` exercises
`verifyArbitrationBatchReplay` when many recorded outcomes disagree at once.
Arbitration rules and the stored record format are left unchanged.

## Fixture assumptions

- Legitimate records are generated offline through `evaluateAndRecordArbitration`
  with an in-memory local store keyed by `(tenantId, runId, headSha)`.
- Batches mix three finding categories cyclically:
  - **Human escalations** (`human_review` / `verifier_evidence_missing` /
    `consensusOutcome: 'inconclusive'`) with dissenting votes and no verifier.
  - **Unresolved disputes** (`human_review` / `verifier_evidence_insufficient` /
    `consensusOutcome: 'inconclusive'`) with dissenting votes and an inconclusive
    verifier verdict.
  - **Reproducible blockers** (`veto` / `reproduced_blocker` /
    `consensusOutcome: 'accepted'`) with an independent confirmed verifier and
    opposing votes, including unanimous `disagree` votes.
- Stored records are round-tripped through `JSON.parse(JSON.stringify(...))`
  before mutation and replay.
- Sentinel strings are placed in raw finding titles, bodies, evidence references,
  and foreign record fields to assert that diagnostics never echo raw evidence
  or foreign record details.
- Tests use the current implementation limits in `arbitration-batch-replay.ts`:
  at most 1,000 retained input rows and at most 100 returned discrepancies.

## Local command

```bash
pnpm --filter @ctr/review exec vitest run test/arbitration-discrepancy-overflow.test.ts --maxWorkers=1
```

## Covered scenarios

- Opposing votes (including majority and unanimous `disagree`) never clear a
  reproduced blocker.
- Exactly 100 mixed discrepancies (`missing`, `duplicate`, `foreign`, `changed`)
  report `status: 'mismatch'`, `truncated: false`, and full `checkedRecords`.
- 101 mixed discrepancies cap output at 100 items with `truncated: true`.
- Late discrepancies following a 150-record matching prefix behave identically at
  100 (`truncated: false`) and 101 (`truncated: true`).
- Reordered JSON-round-tripped records match when clean and truncate safely when
  101 discrepancies are present.
- At the 1,000-record input limit, a clean reordered replay matches, a
  1,000-row input with 101 foreign rows mismatches with `truncated: true`, and
  a 1,001-row input returns a single bounded `invalid` discrepancy.
- In every overflow case, a clean replay immediately afterward still succeeds.

This suite runs completely offline with an in-memory store and does not prove
durable database persistence, source authentication, or live review execution.
