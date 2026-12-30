# JourneyWise CI evidence evaluation

The versioned JourneyWise manifest already lists Playwright journeys, screenshots
and traces as Tier 1 evidence. Generic upload and check-annotation code also
exists, but it does not supply JourneyWise finding matches.

`evaluateJourneyWiseCi` is an offline evaluation seam. It accepts normalized
Tier 1 or 2 records with installation, repository and head scope, a finding ID,
an evidence reference, and an outcome. The caller must authorize the sources,
verify the outcome and the finding association, and establish whether the
snapshot is complete. The function cannot establish these facts from an uploaded
artifact or screenshot. Any scope mismatch rejects the entire input. Only a
matching reproduced test or verified runtime outcome raises the `model_inferred`
baseline. An observation alone does not raise it. A complete empty snapshot yields
an explicit absence notice; an incomplete empty snapshot reports unknown
availability. For nonempty snapshots without a match, the notice distinguishes a
complete scan from an incomplete snapshot where unavailable records may match.

This helper does not discover or ingest customer CI evidence, authenticate the
caller, or modify review cards and summaries. Connecting trusted sources and
presentation requires the upload-binding dependency and review runtime wiring;
no live GitHub or customer CI integration is demonstrated here.

## Head-bound assessment entry point

`assessJourneyWiseCi` is an internal entry point alongside
`evaluateJourneyWiseCi` for callers that already hold a trusted finding snapshot.
It is exported from `packages/review/src/journey-wise-ci.ts` and does not change
the existing `evaluateJourneyWiseCi` contract or the `@ctr/review` package entry
point exports.

Before forwarding normalized observations to `evaluateJourneyWiseCi`,
`assessJourneyWiseCi` verifies that:

- the caller supplies an independent `finding.headSha` as a 40-character
  lowercase hexadecimal SHA;
- `finding.headSha` equals `scope.headSha`, rejecting a retained finding from a
  previous head even when it reuses the same finding ID; and
- the remaining `scope`, `finding`, `complete` and `evidence` fields conform to
  the existing strict schema, preserving the `model_inferred` baseline and
  rejecting any evidence scope mismatch.

It returns the existing `evidenceLevel`, `notice` and `evidenceRefs` fields
together with consistent `card` and `summary` notices set to `notice`.
Browser execution, artifact uploads, authentication, caller authorization,
finding-link verification and production card or summary presentation remain
outside this helper.
