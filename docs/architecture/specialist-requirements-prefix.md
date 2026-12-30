# Specialist stage linked-requirements prefix forwarding

`executeSpecialistStage` in `packages/model-registry/src/specialist-stage.ts` accepts an optional `requirementsLoader` on `SpecialistStageDependencies`, typed directly from the existing fifth argument of `consumeSharedPrContext` (`Parameters<typeof consumeSharedPrContext>[4]`). The stage forwards that dependency unchanged into `consumeSharedPrContext` without changing the `shared-prefix-only/v1` prompt format, modifying `@ctr/review`, or adding a separate validator.

## Behavior

- **First consumption:** When `requirementsLoader` is supplied, `consumeSharedPrContext` invokes it only inside first artifact creation after admitted capture authorization succeeds. Validation, binding checks, provenance checks, byte budgeting, and SHA-256 hashing stay in `consumeSharedPrContext`.
- **Shared committed prefix:** Preflight (`preflightInputTokens`) and model invocation (`runtime.invoke`) receive the same frozen message prefix containing the exact committed UTF-8 context bytes, including the validated `requirements` section.
- **Subsequent specialist reuse:** A second specialist stage sharing the same artifact repository rechecks admitted capture authority via `reader.read` and reuses the committed bytes without invoking `requirementsLoader` again. If capture authority is revoked on replay, the stage fails as incomplete with no preflight, invocation, or requirements reload.
- **Unconfigured default:** When `requirementsLoader` is omitted, `auxiliary.requirements` retains `status: 'unknown'` with no `items`, `sourceId`, or `sourceDigest`.
- **Stale binding and cancellation:** A stale binding returned by `requirementsLoader` fails the stage as incomplete, and aborting the signal during requirements loading returns `cancelled` as incomplete. In both cases, neither preflight nor invocation runs and nothing is committed to the repository, leaving a later valid attempt free to commit. A stale capture binding from `reader.read` also prevents loader invocation, preflight, invocation, and commit.

## Offline limits

The tests in `packages/model-registry/test/specialist-requirements-prefix.test.ts` use only synthetic manifests, an in-memory `SharedPrContextArtifactRepository`, a fake admitted reader, and a synthetic loader. They verify prefix byte identity and fail-closed behavior offline. They do not select a production linked-requirements source, activate a provider or worker, add public configuration, perform network access, or verify live provider cache hits. Full completion of #343 and #789 remains open, including production source selection, authorization, provider conformance, and live validation.
