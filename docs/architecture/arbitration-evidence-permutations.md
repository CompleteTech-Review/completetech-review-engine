# Arbitration evidence attribution under permutations

`packages/review/test/arbitration-evidence-permutations.test.ts` checks that
`evaluateAndRecordArbitration` keeps evidence, verifier assessments and
arbitration outcomes bound to the right finding when a single batch contains
multiple disputed findings with the same `agentId` and `severity`.

## Scenario

- Two disputed `blocker` findings from the same producer agent with different
  verifier decisions: one `confirmed` (`test_reproduced`) yielding `veto`, and
  one `inconclusive` (`test_reproduced`) yielding `human_review`
  (`verifier_evidence_insufficient`).
- One undisputed `blocker` control from the same producer agent with unanimous
  agreement and no arbitration decision.
- Multiple evidence references per finding so evidence ordering is exercised.

## What the tests verify

1. **Order independence and single-finding equivalence.** Six deterministic,
   independently shuffled batches (findings, evidence lists, rosters, votes and
   node `dependsOn`) produce the exact canonical `assessment`, `consensus`,
   `arbitration` and sorted `evidenceRefs` captured when each finding is
   evaluated separately.
2. **Pre-recorder rejection.** Moving only a verifier evidence reference across
   findings (with either its original or destination `findingId`), changing one
   evidence item's `runId`, or duplicating the last evidence reference rejects
   before invoking the recorder.
3. **Failure followed by valid replay.** A thrown recorder error returns
   `{ status: 'incomplete', reason: 'recording_failed' }` without exposing
   decisions. Replaying a differently shuffled equivalent batch records the
   identical canonical batch, and a subsequent retry replays it.

## Boundaries

No defect was found in `evaluateAndRecordArbitration`; veto rules, persistence
interfaces and production code remain unchanged. No changeset is required
because this change is test- and documentation-only. The suite uses an
in-memory capturing recorder and does not verify durable storage, network
recovery, authorization or live review publication.
