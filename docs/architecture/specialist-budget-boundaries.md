# Specialist stage budget boundary cases

`specialist-budget-boundaries.test.ts` exercises `executeSpecialistStage` through the actual `RegistryRuntime`, backed by a synthetic in-memory registry selection and `MockProviderAdapter`. The stage binding uses a valid manifest with input and output ceilings of 1,000 tokens, tighter committed stage limits of 100 input and 50 output tokens, and a model-specific preflight result of 80 input tokens. This keeps manifest, stage and preflight limits independent in the ordinary invocation cases.

The synthetic cases cover:

- Input usage equal to the preflight bound (80) succeeds; usage of 81 fails even though it is below the 100-token stage limit.
- Input usage equal to the stage limit (100) succeeds when preflight returns 100. A preflight result of 101 is rejected before invocation.
- Output usage equal to the stage limit (50) succeeds; usage of 51 returns an incomplete failure.
- For each input and output dimension, a stage limit equal to its manifest ceiling is admitted, and a stage limit one token above the manifest ceiling is rejected before context reading.
- A valid finding returned alongside over-limit usage does not escape in the stage result.
- The provider request preserves the pinned shared-context prefix and carries the stage's effective output ceiling.

These tests use synthetic usage and an in-memory provider. They do not activate a provider, test timeout behavior, or change cost policy.
