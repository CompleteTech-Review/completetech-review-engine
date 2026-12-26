# SpecTrace review contract

This versioned replacement rubric corresponds to `spec-trace-review-rubric` 0.1.0 in the published SpecTrace manifest. The original product specification is unavailable; this is an offline engineering contract, not evidence of recovered §12 or §16 wording or owner approval.

For each change, compare available linked requirements, project fields, feature scenarios and requirement traces to the captured code and tests. Treat missing or partial context as unknown. Cite the requirement and affected location, explain the behavior and its impact, and propose a concrete correction. Do not invent requirements or claim a test ran. Inspect:

- Domain services: invariants, rules and expected outcomes against the stated requirement.
- Business workflows: ordered steps, error and alternate paths, and whether a required path can complete.
- Validation logic: accepted and rejected inputs, boundaries and consistency with the requirement.
- State transitions: permitted and forbidden transitions, prerequisites and resulting state.
- Acceptance criteria: trace each available criterion to implementation and supporting tests; identify an observable gap, not merely missing documentation.

| Actionable output                       | Finding type                   | Maximum evidence level in this contract |
| --------------------------------------- | ------------------------------ | --------------------------------------- |
| Requirement missing from implementation | `missing-requirement`          | `model_inferred`                        |
| Wrong business formula or boundary      | `incorrect-calculation`        | `model_inferred`                        |
| Broken workflow or state transition     | `broken-workflow`              | `model_inferred`                        |
| Uncovered acceptance criterion          | `acceptance-criteria-coverage` | `model_inferred`                        |

These ceilings apply to model output only. Linked issue text and CI results do not automatically elevate a finding. Independently trusted evidence must be assigned by the existing evidence pipeline; this contract does not implement that pipeline. Model-inferred findings remain advisory under the default policy.

`buildSpecTracePrompt` puts the unchanged shared PR context before the specialist instructions so it can serve as a common prefix. Its marker check is not authentication: the caller must verify the context's tenant, run, head, digest and authorization. It does not configure or prove provider caching. The strict `SpecTraceFindingSchema` extends the existing finding shape with type and requirement, rejects unknown fields including free-text verdicts and decisions, and requires the agent, open status and model evidence. Decisions remain the responsibility of the deterministic policy engine.

The current shared stage has a generic prompt and finding envelope, requires the output identifier `findings`, and does not resolve this rubric or extension; the SpecTrace manifest declares `specialist-finding`. Therefore this contract is not yet wired into live stage execution. A runtime owner must resolve the manifest/output contract, validate extensions at the stage boundary and demonstrate shared-prefix caching with an approved provider. Tier 0 collection, CI ingestion, interview rubric and evaluation floor belong to separate tasks. No live review was performed.
