# Pinned inherited policy snapshot

`apps/worker/src/resolve-base-policy.ts` snapshots `inheritedLayers` before
`resolveBasePolicy` awaits `client.read({ baseBranch, baseSha }, signal)`.

## Why

Previously, `const layers = [...inheritedLayers]` only copied the outer array. Nested
`PolicyLayer` objects, their `values` records, and the `mandatoryAgents` and
`allowedProviders` arrays remained shared with the caller while the asynchronous base blob
read was in flight. A caller mutating those objects or lists could relax the floor checked
against the base configuration or cause overlapping calls to drift from the constraints
that belonged to each call when it started.

## Behavior

Before calling `client.read`, `snapshotInheritedLayers`:

- Iterates by index so sparse arrays are validated rather than skipped.
- Parses each entry with `PolicyLayerSchema.parse` from `@ctr/core`, rejecting unknown
  fields and invalid values before any reader call.
- Rejects duplicate scopes within `inheritedLayers` with the same
  `duplicate policy scope: <scope>` error used by `resolvePolicy`.
- Clones and freezes each layer object, its `values` record, and any `mandatoryAgents` or
  `allowedProviders` array (preserving `null` when `allowedProviders` is `null`), then
  freezes the outer snapshot array in input order.

After the deferred read returns, `resolveBasePolicy` verifies the source identity and
blob SHA, parses YAML with the existing restricted `parseRepositoryPolicyYaml` profile,
and resolves the repository policy against the frozen snapshot so original layer order,
source identities, thresholds, mandatory agents, provider restrictions, and observed blob
provenance are preserved. No persistence, new authorization rules, or PR-head reads are
added.

## Offline test coverage

`apps/worker/test/inherited-policy-snapshot.test.ts` uses deferred mock readers to cover:

- Valid resolution retaining original effective policy, canonical layer order, versions,
  and blob provenance after nested object, list, and array mutation during the read.
- Rejection of base configurations that violate the original `requireVerifier`,
  `mandatoryAgents`, `allowedProviders`, `maxReviewUnits`, or `minimumConfidence` floor
  after the caller relaxes the inherited layer during the read.
- Two overlapping calls sharing mutable inherited layer state with different effective
  constraints, resolving out of order without cross-contamination.
- Rejection of invalid inherited layers, duplicate scopes, and sparse arrays before the
  reader is invoked.
- Continued rejection of malformed YAML after a deferred read without falling back to
  defaults.

## Limits

- All verification here is offline with caller-supplied deferred mock readers. Live GitHub
  App fetches, persisted configuration/run binding, and end-to-end PR base-versus-head CI
  coverage remain outside this change and stay open under #346 and #347.
- Confirming the trusted admission and tenant authorization boundary for binding effective
  base policy to each run remains an owner decision.
