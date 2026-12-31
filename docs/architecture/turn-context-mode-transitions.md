# Turn context mode transition isolation

[turn-context-mode-transitions.test.ts](../../packages/review/test/turn-context-mode-transitions.test.ts)
exercises context isolation across a sequence of mode transitions using the
existing `buildSharedPrContext`, `buildWorkflowTurnContext`, and
`executeWorkflowModelStep` helpers with synthetic handlers. No runtime behavior,
workflow document schema, or supported `model_turn` context mode (`fresh` and
`continued`) is changed; `findings-only` is exercised directly through
`buildWorkflowTurnContext`.

## Fixtures

- **Shared base contexts:** Two `buildSharedPrContext` artifacts at the same
  `headSha` (`'a'.repeat(40)`) and `tenantId`, representing distinct runs
  (`RUN_ID_A` and `RUN_ID_B`) with distinct `snapshotId` values. Their diffs carry
  an opaque sentinel (`ordinary-diff-content-no-turn-markers`) with no turn
  markers.
- **Markers:** `TRANSCRIPT_MARKER` (`synthetic-transcript-marker-run-a-turn-1`)
  appears only in the continued turn's `prior.transcript`. `FINDING_MARKER`
  (`synthetic-finding-marker-run-a-turn-2`) appears only in the structured
  finding passed to `findings-only` mode.
- **Models:** `MODEL_V1` (`modelRevision: 'v1'`) and `MODEL_V2`
  (`modelRevision: 'v2'`) under the same synthetic provider and model name.
- **Synthetic executor:** Records each `SyntheticTurnRequest` passed to
  `executeWorkflowModelStep` and returns a bound result within output-token and
  cost ceilings.

## What the test establishes

1. **Sequential mode isolation in one run:** Within `RUN_ID_A`, the decoded
   `ctr-workflow-turn-context-v1` payloads match the exact allowed keys for each
   step:
   - `turn-1-fresh` (`fresh`): contains only `formatVersion`, `mode`, and `base`;
     neither marker appears.
   - `turn-2-continued` (`continued`): carries `transcript` with
     `TRANSCRIPT_MARKER` and does not contain `FINDING_MARKER`.
   - `turn-3-findings-only` (`findings-only`): carries `findings` with
     `FINDING_MARKER` (normalized with `status: 'open'`), omits `transcript`,
     and does not contain `TRANSCRIPT_MARKER`.
   - `turn-4-fresh-sibling` (`fresh`, `dependsOn: []`): built from the original
     base, matches the initial fresh payload, and contains neither marker.
   - The embedded `ctr-shared-pr-context-v1` base remains free of both markers
     in every step.
2. **Cross-run isolation at the same head SHA:** `RUN_ID_B` at the same
   `headSha` cannot reuse `RUN_ID_A`'s base, transcript, or findings. Its own
   fresh turn succeeds with `RUN_ID_B`'s base and contains no markers from
   `RUN_ID_A`.
3. **Model revision pinning on continuation:** Continuing from a `MODEL_V1`
   predecessor with a `MODEL_V2` node or turn fails with `predecessor_mismatch`
   before the executor is called.
4. **Immutability after serialization:** Mutating `prior.transcript` or
   `findings.records` in place after serialization does not alter previously
   returned payloads. Mutating `prior.model.modelRevision` or
   `findings.binding.runId` causes subsequent calls to reject.
5. **Reusable base preservation:** Rejected transitions (`unexpected_prior`,
   missing/ambiguous predecessors, transcript smuggling in `findings-only`, and
   `headSha` mismatches) do not invoke the executor and leave the base artifact,
   its byte length, its SHA-256 digest, and fresh-mode output unchanged.

## Scope and limits

These checks cover offline in-memory composition and payload decoding with
synthetic fixtures only. They do not verify caller authorization, live model
providers, persistence, workflow graph scheduling, or `findings-only` as a
`WorkflowNodeSchema` `model_turn` mode.
