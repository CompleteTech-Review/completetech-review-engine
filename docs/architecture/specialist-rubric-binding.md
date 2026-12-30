# Specialist rubric binding (TestPilot)

`executeSpecialistStage` accepts an optional, trusted `rubric` field on `TrustedSpecialistStageBinding` (`TrustedSpecialistRubricBinding`). When omitted, the stage behaves identically for generic callers: it emits `buildSharedSpecialistPrefix` plus the `Agent:...;Head:...;Scope:...` user block, uses the `specialist_findings_v1` declarative envelope, and validates each finding with `FindingSchema`.

When `rubric` is provided, `resolveSpecialistRubricContract` in `packages/model-registry/src/specialist-rubric.ts` requires an exact pin before any context read, repository call, token preflight, or runtime invocation:

- `rubric` must contain only `key` and `rubricRef`, with `key === 'test-pilot'`.
- The validated manifest's `key` must also be `'test-pilot'`.
- `rubric.rubricRef` must contain only `key` and `version`, matching the validated manifest's `rubricRef.key` and `rubricRef.version`.

Any mismatch or unexpected key returns `{ status: 'failed', decision: 'incomplete' }` without side effects.

## Prompt and validation contract

The TestPilot path calls `testPilotPrompt(artifact.encodedContext)` once on the verified shared artifact so the shared prefix bytes appear exactly once and match `buildSharedSpecialistPrefix(artifact.encodedContext)`.

The provider envelope `test_pilot_findings_v1` is built from check-free Zod primitives (`string`, `number`, `enum`, `array`, `object`, `optional`) so it compiles through `checkProviderRequest` and the registry runtime. After receiving a bounded response snapshot, the stage rejects unknown top-level output keys, rejects unknown keys on each finding before envelope parsing can strip them, and validates every finding with `TestPilotFindingSchema`. Existing identity, `headSha`, `model_inferred` evidence, `open` status, duplicate-id, token preflight, budget, deadline, and cancellation checks remain in force. Malformed or mixed outputs fail atomically as `{ status: 'failed', decision: 'incomplete' }`.

## Scope and limits

This is an offline library path only. It does not change live configuration, activate a worker or publisher, call a real provider, or resolve rubrics from external stores. Other specialist rubrics remain unbound until added explicitly.
