# Tier gap relocation comparison

`comparePinnedTierCapabilityGaps` compares the structured output of
`diagnosePinnedTierCapabilities` for two independently supplied snapshots. The
caller must attest that both snapshots describe the same mapping scope. Gap
identity is the tier, exact model ID and revision, diagnostic code, and required
capability. A matched gap is persistent and records whether its primary or
fallback position changed; unmatched after gaps are introduced, and unmatched
before gaps are no longer reported.

No longer reported gaps include a reason. `member-removed` means the exact model
revision is absent from that tier in the second snapshot, so the comparison does
not characterize removal as repair. `gap-no-longer-diagnosed` means that member
remains but the diagnostic is absent. Validation results and diagnostics from
both sides are retained. A validation failure with no attributable diagnostic
is marked inconclusive for that side.

This is an internal pure comparison. `validatePinnedTierCapabilities` remains
the validation authority. The comparison does not activate routing, infer
scope, mutate either input, or make a policy decision.
