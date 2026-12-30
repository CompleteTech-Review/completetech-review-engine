# PipelineGuard deployment smoke binding

`evaluatePipelineDeploymentBinding` is an internal offline adapter. It accepts a trusted
review scope, finding, independently expected deployment binding, completeness flag, and
normalized smoke observations. The expected binding pins deployment ID, environment,
artifact identity, finding fingerprint, installation, repository and head. An observation
can reach `evaluatePipelineGuardEvidence` only when all of those fields match exactly.
Observations from another environment, another deployment of the same artifact, an earlier
deployment, or another fingerprint cannot promote the finding. Passing checks also do not
promote it.

The adapter rejects scope or finding mismatches, duplicate full observation identities,
invalid fields, and more than 2,000 observations. Reordering distinct observations does not
change the result. An incomplete input remains `unknown`; a complete input with no matching
observation reports confirmed absence in both the card and summary. A complete matching
observation establishes availability, while only a reproduced test or runtime result raises
the evidence level.

This module does not authenticate a smoke runner, authorize a source, prove artifact
provenance, establish deployment freshness, or determine snapshot completeness. The caller
must verify these facts independently and supply the authoritative expected binding. No
workflow provider, deployment path, public export, card integration, or report format is
changed. Retry selection remains an upstream caller responsibility. Live integrations and
provider behavior remain unverified.

Focused check: `pnpm --filter @ctr/review exec vitest run test/pipeline-deployment-binding.test.ts`.
