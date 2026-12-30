# Consensus policy grid

`packages/core/test/consensus-policy-grid.test.ts` exhaustively exercises the two
supported `evaluateWorkflowConsensus` strategies against an independent small-roster
oracle without introducing new policies or changing thresholds.

## Tested strategy subset

The grid covers only the two strategies currently supported by `WorkflowNodeSchema`
and `evaluateWorkflowConsensus`:

- `all`: unanimous agreement across the full fixed roster with no missing records.
- `majority`: strictly more than half (`agree * 2 > rosterSize`) of the full fixed
  roster agreeing, with no missing records. Ties resolve to `unresolved`.

Other policy variants referenced by Original Product Spec v1.2 §16 (for example,
primary-only, explicit human signoff, arbitration, and severity-based veto) are not
implemented in `evaluateWorkflowConsensus` and remain open for owner confirmation
(`#387`). Live interpreter execution, gate timeouts, persistence, and finish
completeness remain outside this offline test (`#793`).

## Enumeration space and oracle

For each strategy, the test keeps the roster fixed across sizes `2`, `3`, and `4`,
using predecessor IDs `pred-a` through `pred-d` mapped to distinct agents. Each
predecessor takes one of four states: `agree`, `disagree`, `abstain`, or `missing`
(no record supplied).

- Roster size 2: `4^2 = 16` patterns
- Roster size 3: `4^3 = 64` patterns
- Roster size 4: `4^4 = 256` patterns
- Total per strategy per scenario: `336` patterns (`672` strategy-pattern pairs)

An independent oracle computes expected `counts` (`agree`, `disagree`, `abstain`,
`total`), sorted `missingPredecessors`, present predecessor order, and `outcome`
(`accepted` or `unresolved`) directly from the documented full-roster rules.

## Finding scenarios and downstream propagation

Each strategy-pattern pair runs across five finding scenarios:

- `open-test-reproduced-blocker` (`status: 'open'`, `severity: 'blocker'`, `evidenceLevel: 'test_reproduced'`)
- `open-runtime-verified-blocker` (`status: 'open'`, `severity: 'blocker'`, `evidenceLevel: 'runtime_verified'`)
- `regressed-test-reproduced-blocker` (`status: 'regressed'`, `severity: 'blocker'`, `evidenceLevel: 'test_reproduced'`)
- `regressed-runtime-verified-blocker` (`status: 'regressed'`, `severity: 'blocker'`, `evidenceLevel: 'runtime_verified'`)
- `nonblocking-resolved-control` (`status: 'resolved'`, `severity: 'blocker'`, `evidenceLevel: 'test_reproduced'`)

The resulting `decision` is carried through `deriveWorkflowState` and
`mapWorkflowStateToCheck` across `fail_closed`, `fail_open`, and
`fail_closed_for_mandatory`:

- For all four reproduced-blocker scenarios, no vote pattern (including unanimous
  `disagree` or all missing records) removes the block: `reproducedBlocker` stays
  `true`, `decision.outcome` stays `'blocking'`, workflow state stays
  `'changes_requested'`, and check mapping stays `'failure'` / `'REQUEST_CHANGES'`
  even under `fail_open`.
- For the resolved nonblocking control, any `disagree` vote yields workflow state
  `'disputed'` (`'action_required'` / `'COMMENT'`, `blocking: true`,
  `requiresHuman: true`), while patterns with no disagreement yield
  `'approved_with_notes'` (`'success'` / `'COMMENT'`, `blocking: false`,
  `requiresHuman: false`).

## Diagnostics and bounds

- Every assertion includes a reproducible case label:
  `strategy=<strategy> roster=<size> scenario=<name> votes=<slot,...>` (with
  `failureMode` and `mandatory` appended for check-mapping assertions).
- Runtime stays bounded to 3,360 in-memory evaluations across tight loops with no
  generated permutation snapshots.
