# DocSmith review contract

This offline replacement rubric corresponds to `doc-smith-review-rubric` 0.1.0 in the existing DocSmith declaration. The original product specification is unavailable; this contract does not claim to recover its wording or owner approval.

Review the captured change and available documentation together. Cite an affected location, describe the audience and impact, and propose a specific correction. Treat unavailable or partial material as unknown, not proof of absence or failure. Do not claim a command or example ran without independently supplied evidence.

- READMEs: check the project's introduction, entry points and links against the available change.
- API documentation: compare available endpoint, parameter, response and error descriptions with the implementation and stated contract.
- Examples: inspect snippets and commands for discrepancies with available APIs and prerequisites; distinguish apparent defects from executed failures.
- Setup instructions: check prerequisites, configuration and sequence for missing or stale steps and observable onboarding obstacles.
- Contributor guides: check build, test and contribution instructions against available project configuration and workflows.

| Actionable output      | Finding type             | Maximum evidence for this model-output contract |
| ---------------------- | ------------------------ | ----------------------------------------------- |
| Missing documentation  | `missing-documentation`  | `model_inferred`                                |
| Outdated documentation | `outdated-documentation` | `model_inferred`                                |
| Broken example         | `broken-example`         | `model_inferred`                                |
| Onboarding friction    | `onboarding-friction`    | `model_inferred`                                |

These are ceilings for model output, not ceilings for independent tool evidence. The existing [CI projection](docsmith-ci-evidence.md) handles separately trusted linked evidence; a model must not assign itself a higher level. Tier 0 and CI availability do not automatically establish that a particular finding was reproduced.

`buildDocSmithPrompt` places the shared PR context unchanged before specialist instructions, so it can serve as a common cached prefix. Its marker check is not authentication: the caller must authorize and validate the artifact, tenant, run, head and digest. The template does not configure or prove provider caching. The strict `DocSmithFindingSchema` adds finding type, affected audience and recommendation to the shared finding and accepts only DocSmith, open status and model-inferred evidence. Unknown fields, including free-text verdicts and decisions, are rejected. The deterministic policy engine makes decisions; model findings are advisory by default.

The generic shared stage does not resolve this rubric or validate this extension and expects `findings`, while the existing specialist declaration names `specialist-finding`. The runtime owner must resolve that mismatch, integrate the contract at the stage boundary and verify caching with an approved provider. No live review or tool execution is demonstrated here. Tier 0 collection, CI integration, interview rubric and evaluation floor are separate work.
