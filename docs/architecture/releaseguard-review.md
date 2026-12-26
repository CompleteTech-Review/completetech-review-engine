# ReleaseGuard review contract

The existing versioned ReleaseGuard manifest covers the six scope areas, names the baseline and enhanced tools, and references `release-guard-review-rubric@0.1.0`. This offline contract supplies that rubric as an engineering interpretation. The reconstructed specification is a working source, not the unavailable original or an owner approval.

Examine the change against available prior behavior and explicit compatibility promises. Cite the affected surface and location, explain the impact and suggest a concrete remedy. Missing context is not proof of a defect or compatibility. Do not claim a tool or test ran without evidence.

- Public APIs: compare request, response and behavioral contracts with the previous surface and documented clients.
- Package exports: look for removed or changed entry points, symbols and supported import paths.
- Schema changes: examine wire and data schema compatibility, including required fields and readers of old and new versions.
- Versioning: compare the declared bump, release configuration and change records with the observed compatibility impact and stated policy; do not invent a policy.
- Migrations: examine ordering, data preservation and compatibility during mixed-version deployment and rollback.
- Rollout plans: examine sequencing, flags, monitoring and rollback where the available plan and system context support a conclusion.

| Actionable output      | Finding type       | Maximum evidence level |
| ---------------------- | ------------------ | ---------------------- |
| Breaking-change report | `breaking-change`  | `runtime_verified`     |
| Versioning error       | `versioning-error` | `runtime_verified`     |
| Rollout risk           | `rollout-risk`     | `runtime_verified`     |

These ceilings describe possible support from independently trusted matching evidence, not assignments. Without CI evidence the issue's feature caps findings at `static_tool`, which itself requires a matching static tool result. The schema accepts only `model_inferred` for model outputs; it does not run tools or promote evidence. The existing CI evaluator can promote a matching finding to `test_reproduced` under its documented constraints; it does not assign `runtime_verified`.

`buildReleaseGuardPrompt` puts unchanged shared PR context before specialist instructions as a common prefix. Its marker check does not authenticate the context: the caller must authorize and bind the artifact to the tenant, run, head and digest. The template does not configure or prove provider caching. The strict finding extension requires the ReleaseGuard identity, an affected surface, open status and model evidence; it rejects extra fields including verdicts and decisions. The existing deterministic policy computes decisions independently of free text.

The shared stage does not resolve this rubric, invoke this template or validate this extension. Its output identifier differs from the manifest's `specialist-finding`. The runtime owner must integrate reference resolution and validation, reconcile the output contract and verify caching with a provider. The manifest's severity map has no rollout-risk entry; the manifest owner must reconcile it rather than infer a severity here. Baseline tool execution, CI integration, and evaluation floors are separate tasks. No live review was performed; the original specification remains unavailable for comparison.
