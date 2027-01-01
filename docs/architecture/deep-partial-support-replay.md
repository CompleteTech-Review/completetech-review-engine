# Offline Deep partial-support replay

This note extends the existing [Deep preset smoke](deep-preset-smoke.md) evidence beyond clean and unanimously supported fixtures. The replay suite in `apps/worker/test/deep-partial-support-replay.test.ts` loads `docs/examples/workflow-deep-v1.json` and exercises `dispatchWorkflowNode` with `createScannerSpecialistHandlers` and `computeAgentDecision` using a pinned synthetic head and five findings across different severities, evidence levels, and confidences:

- `runtime-blocker` (`blocker`, `runtime_verified`, confidence `0.95`) — blocking
- `test-high-guard` (`high`, `test_reproduced`, confidence `0.85`) — blocking
- `static-medium-note` (`medium`, `static_tool`, confidence `0.9`) — nonblocking (`severity medium is below high`)
- `model-high-advisory` (`high`, `model_inferred`, confidence `0.99`) — nonblocking (`evidence model_inferred is below static_tool`)
- `static-high-low-confidence` (`high`, `static_tool`, confidence `0.6`) — nonblocking (`confidence 0.6 is below 0.7`)

## Scenarios covered

1. **Partial support**: the isolated verifier receives only the pinned head and synthetic diff and returns a strict subset (`runtime-blocker` and `static-medium-note`), including one nonblocking observation. Reconciliation runs `computeAgentDecision` and asserts hand-derived per-finding evaluations, vote summaries, preserved specialist identities, and exact stage order `start → route → deep → verifier → reconcile → finish`. `test-high-guard` remains blocking because verifier votes are recorded and summarized without overriding the deterministic policy.
2. **Reordered findings**: the same five findings are supplied in reversed order with the same partial-support diff. The test asserts that the finding list preserves the submitted order and identities while the computed `AgentDecision` is identical to the original order.
3. **No verifier support**: the verifier returns an empty `supported` list. `voteSummary` is zeroed and `voteSummaries` is empty, while the policy-blocking findings still yield `outcome: 'blocking'`.
4. **Failed verifier on the mixed case**: when the verifier throws, it records `{ nodeId: 'verifier', status: 'failed' }` with `handler_failed`, leaves `verifier` out of saved outputs, and prevents both `reconcile` and `finish` from running while leaving the saved `deep` output intact.

Completed `deep` node replay is also verified to return `already_completed` without invoking the specialist handler a second time.

## Focused command

```bash
pnpm --filter @ctr/worker exec vitest run test/deep-partial-support-replay.test.ts --maxWorkers=1
```

## Fixture limitations

- No production workflow policy, saved output format, or production dispatcher behavior is changed.
- No model calls, external services, or GitHub publication occur.
- Verifier input isolation is enforced only by the synthetic fixture adapter reading `{ head, diff }` instead of `dependencies.deep`; it is not a production confidentiality boundary.
- The corpus owner must still supply an authorized §14 corpus and run the real smoke set. Production owners must approve Deep's production verifier context isolation, permitted model-call budget, and fallback behavior when verification cannot complete.
