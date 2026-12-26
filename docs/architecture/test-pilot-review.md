# TestPilot review contract

Refs #431, CTR-REQ-002 and CTR-REQ-043. This is an offline review contract derived from the issue and the reconstructed specification, not a claim that the unavailable original sections have been verified. The existing specialist inventory already states all six areas of scope; the generic stage already places the shared PR artifact before agent-specific instructions and accepts only open model-inferred findings. Deterministic policy already computes decisions separately from model votes.

## Rubric

Review changed behavior against available tests and evidence. For each actionable issue identify the behavior or test, a concrete scenario and a practical test change. Avoid asserting that an absent test, result or coverage artifact proves a gap when the context is incomplete.

- **Unit:** exercise changed branches, boundaries, invalid inputs and observable outcomes; look for assertions that would detect the wrong result.
- **Integration:** check interactions, error propagation, data contracts and side effects across components, including failure and retry behavior where relevant.
- **E2E:** check important user journeys and authorization boundaries through available system interfaces; identify meaningful missing outcomes rather than prescribing broad suites.
- **Regression:** cover the specific behavior changed or repaired, including previously failing cases and plausible adjacent failure paths.
- **Property-based:** identify invariants, input ranges and edge cases where generated cases could expose failures; recommend examples when a generator would not add value.
- **Mutation:** identify assertions that could pass after a meaningful behavior change; use available mutation results only if they actually cover the affected code.

| Finding kind            | Actionable output                                                                               | Maximum for this model contract |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------- |
| `missing-test-scenario` | Specify an untested behavior and test setup/outcome.                                            | `model_inferred`                |
| `weak-assertion`        | Identify the assertion and the incorrect behavior it misses; suggest an observable assertion.   | `model_inferred`                |
| `coverage-gap`          | Identify changed code or behavior and the evidence missing or gap visible in supplied coverage. | `model_inferred`                |
| `flaky-test-risk`       | Identify the nondeterministic dependency or ordering and a stabilization approach.              | `model_inferred`                |

The ceiling applies to model output, not to all possible evidence for these categories. Source and matching evidence must be independently validated before any stronger level is assigned; a model's wording, a green check or a coverage percentage alone does not prove reproduction. Model-inferred findings cannot block under default policy.

## Template and schema

`testPilotPrompt` places the unchanged encoded shared PR context after the same system instruction used by the opt-in stage and before the specialist instruction. It treats repository content as untrusted. The caller must first authorize, bind and validate the artifact as described in [the stage boundary](specialist-stage.md); the template does not do that itself. Provider cache controls, cache eligibility and observed hits are separate. The current adapter cannot set a breakpoint after the shared user message.

`TestPilotFindingSchema` extends the common finding with a closed kind, nonempty scenario and recommendation. It accepts only the TestPilot identity, open status and model-inferred evidence, and rejects unknown fields including free-text verdicts and decisions. Parsing is not a policy decision or proof of truth. The existing deterministic decision function evaluates findings and tools, and rejects an input containing a top-level free-text verdict.

This contract is not wired into the stage, registry, worker or publisher. The inventory's `specialist-finding` output and the stage's required `findings` output are not currently compatible, and the stage has no rubric-reference resolution or extension transport. Integrators must resolve those contracts, validate context and extensions at the actual stage boundary, preserve the extension through persistence and evaluate policy separately. Tier 0 mapping/check results, enhanced CI evidence and evaluation floors are separate tasks. Live caching, provider behavior and end-to-end review remain unverified.
