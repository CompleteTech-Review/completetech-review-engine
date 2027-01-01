# Specialist stage concurrent deadline cohort

`packages/model-registry/test/specialist-deadline-cohort.test.ts` exercises two concurrent `executeSpecialistStage` calls for distinct run agents (`alpha-reviewer` and `beta-reviewer`) sharing one verified PR context artifact in a single run, using deterministic clocks (`vi.useFakeTimers({ now: 0 })`) and local in-memory doubles.

No scheduler is added, runtime behavior is unchanged, and no provider cache hit is inferred.

## Focused Vitest command

```bash
pnpm --filter @ctr/model-registry exec vitest run --maxWorkers=1 test/specialist-deadline-cohort.test.ts
```

## What the replay proves

- **Shared context built once and entered concurrently**: a controlled reader barrier holds both agents in `reader.read` until both arrive, then releases them together against a single serializing `SharedPrContextArtifactRepository` (`createCount === 1`).
- **Identical shared prefix bytes, distinct invocation identities and abort signals**: for each agent, `preflightInputTokens` and `runtime.invoke` receive the same frozen `RegistryInvocation` object and identical shared message bytes (`messages.slice(0, -1)`). Those shared prefix bytes are byte-for-byte equal across both agents while the trailing user message, `RegistryInvocation` identity, and `AbortSignal` stay distinct per agent and separate from the parent signal.
- **Isolated deadline timeout with reversed roles**: an invocation barrier holds both calls in flight until both enter `invoke`. Advancing the fake clock to the shorter deadline (`1000ms`) aborts only the timed-out sibling's signal and settles it to `{ status: 'timed_out', decision: 'incomplete' }` while the surviving sibling's signal remains active and completes inside its own deadline (`2000ms`) with its own findings and per-stage usage. The scenario is repeated with `alpha-reviewer` and `beta-reviewer` swapped.
- **Late adapter responses cannot override or leak**: resolving the timed-out (or cancelled) sibling's deferred response after settlement leaves its result as `timed_out` (or `cancelled`) and does not leak its findings or usage into the sibling result.
- **Explicit parent cancellation**: aborting the parent `AbortController` while both stages are in flight propagates cancellation to both dependency signals without leaking the parent's abort reason, settles both stages to `{ status: 'cancelled', decision: 'incomplete' }`, ignores late responses for both, and releases timers.
- **Mandatory-work decision logic stays fail-closed**: carrying stage outcomes through `computeAgentDecision`, `deriveWorkflowState`, and `mapWorkflowStateToCheck` (even under `failureMode: 'fail_open'`) confirms that a timed-out, cancelled, or omitted required specialist produces `state: 'incomplete'`, `blocking: true`, `requiresHuman: true`, `effectiveFailureMode: 'fail_closed'`, and `checkConclusion: 'action_required'`. A control case confirms the cohort reaches `approved_with_notes` / `success` only when both required agents complete with non-blocking findings.

## Limits

- Uses offline synthetic doubles and fake timers; it does not test live provider adapters, network cancellation, real billing reconciliation, provider-side prompt cache hits, or worker/Temporal scheduling.
- Does not establish authorization or quota authority or satisfy the live/integrated runtime acceptance gates referenced in #61, #92, or #226.
