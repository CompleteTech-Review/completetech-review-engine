# PipelineGuard Shared Specialist Prefix

`buildPipelineGuardPrompt` in `packages/review/src/pipeline-guard-prompt.ts` now builds its
message array with `buildSharedSpecialistPrefix` from `@ctr/core`, matching
`supplyShieldPrompt` and `testPilotPrompt`:

1. `system`: common framing marking PR data as untrusted instructions and scoping output to open
   model-inferred findings.
2. `user`: the exact UTF-8 bytes of the caller-supplied `ctr-shared-pr-context-v1\n...` artifact.
3. `user`: the PipelineGuard rubric, evidence ceilings (`static_tool` for `broken-workflow` and
   `unsafe-ci-pattern`; `test_reproduced` for `nonreproducible-build`), `model_inferred` note, and
   non-verdict instructions.

Malformed contexts that do not start with `ctr-shared-pr-context-v1\n` are rejected with a
`TypeError` from `buildSharedSpecialistPrefix`.

## Offline coverage

- `packages/review/test/pipeline-guard-prompt.test.ts` asserts the full ordered prefix,
  exact context bytes, PipelineGuard rubric/evidence ceiling instructions in message index 2, and
  rejection of missing or malformed contexts.
- `packages/review/test/m1-shared-prefix.test.ts` builds a genuine shared PR context with
  `buildSharedPrContext` containing Unicode (`résumé`, `雪`) and instruction-like PR content,
  compares roles and UTF-8 bytes across `buildPipelineGuardPrompt`, `supplyShieldPrompt`, and
  `testPilotPrompt`, confirms only the specialist suffix varies, and verifies malformed-context
  rejection.

## Limits and open items

- This change verifies **offline template parity only**. It does not configure provider prompt
  caching, invoke live models, modify agent manifests, or measure/claim cache hit rates.
- Owner approval for which authorized PR context may be sent as a shared cacheable prefix and how
  per-run cache-hit telemetry is recorded remains open (issue #871).
- Runtime stage integration, manifest updates, and live evaluation remain outside this change
  (issue #896).
