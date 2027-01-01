# Specialist shared-context creator recovery

`packages/model-registry/test/specialist-creator-recovery.test.ts` exercises `executeSpecialistStage` against a controlled in-memory implementation of `SharedPrContextArtifactRepository`. Promise barriers hold and release a delayed requirements source load, so cancellation, waiter behavior, and retries are observed without sleeps, provider calls, or persistent storage.

## Observed behavior

- The first stage starts artifact creation and a second stage joins the same in-flight creation. Aborting the creator makes its stage return `cancelled` with an incomplete decision and prevents preflight and gateway invocation. The repository operation remains pending until the delayed source loader is released; because the loader returns after the creator signal is aborted, context consumption rejects before artifact publication.
- The waiter shares that failed creation and returns `failed` with an incomplete decision. The repository has no committed artifact and no pending entry after rejection. The test explicitly retries with the waiter's same valid binding. The retry creates one complete artifact, and a subsequent specialist reuses its exact UTF-8 prefix bytes. The stages retain separate input and output token budgets.
- A separate rejected source load also leaves no committed artifact or pending entry and never reaches preflight or the gateway. Retrying the same binding succeeds and commits one artifact.

The in-memory repository follows the documented `SharedPrContextArtifactRepository.getOrCreate` contract: one creator per absent tenant/run key, commit before successful return, immutable reuse, and an absent, retryable key after rejected creation. A waiter's abort signal only cancels that wait; it does not cancel the shared creator. In this case the creator itself is cancelled, so the shared create rejects and the waiter observes a failed stage. This test does not infer that a waiter can take over a still-running creator.

## Offline limits

The test uses synthetic bindings, a fake admitted-context reader, a controlled requirements loader, the in-memory atomic repository, and mock preflight and gateway functions. It establishes stage outcomes and artifact behavior for these cases only. Provider activation, prompt-cache behavior and metrics, production repository concurrency, and database transaction semantics remain outside this test.
