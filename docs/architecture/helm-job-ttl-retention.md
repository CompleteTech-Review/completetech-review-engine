# Helm Job TTL retention

`compareHelmJobTtlRetention` is an internal offline helper for comparing caller
decoded `ttlSecondsAfterFinished` observations for retained batch `Job` and
`CronJob` templates across two Helm render inventory projections.

Inputs are complete projections for the same chart name and matching render
contexts, with at most 10,000 observations per side. Observations match exact
inventory identity (`apiVersion`, `kind`, `name`, and `namespace`) and contain
either a non-negative safe integer number of seconds or `null` for a known
absent setting. A numeric zero is explicit and remains distinct from absence.
An omitted observation means template details are unavailable. Findings include
both source template paths and document indexes and are deterministically
ordered by resource identity.

`imposed` reports a transition from known absence to a numeric TTL, and
`shortened` reports a decrease between numeric TTLs. Equal or increased TTLs
produce no finding. Incomplete or failed renders and mismatched render contexts
produce diagnostics without a comparison. Duplicate identities, unmatched or
duplicate observations, invalid seconds, and oversized inputs are rejected as
`invalid normalized input`.

This evidence describes configured TTL limits only. It does not predict actual
Job deletion time, establish that a controller or TTL-after-finished feature is
available, execute Helm, parse YAML, or contact a cluster. It is capped at
`static_tool` and remains separate from execution deadlines and CronJob history
counts.
