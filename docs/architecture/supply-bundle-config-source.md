# SupplyShield snapshot bundle configuration source selection

`runSupplySnapshotBundleWithConfigSource` is an opt-in offline adapter around
`runSupplySnapshotBundle` that extends fork configuration selection to the full
SupplyShield bundle, including the separate Syft SBOM identity.

For every requested report tool and for Syft, the adapter calls
`selectToolConfigSource` with trusted canonical base and head repository IDs and
that entry's repository and platform configuration references. Resolution runs
to completion before `runSupplySnapshotBundle` is called, so any unavailable
selection (unknown repository identity, invalid same-repository reference, or
missing or invalid platform configuration on a fork) returns an explicit
`unavailable` result without invoking any report executor, ingestion port,
Syft executor, or SBOM storage port.

Equal opaque reference strings remain distinct because each injected executor
receives an immutable `configuration` object containing both the selected
`source` namespace (`platform` or `repository`) and `configurationRef`. The
same selection is preserved alongside each report outcome and the SBOM outcome,
including when one report fails or a pre-aborted signal returns cancelled
outcomes. Existing snapshot agreement, version pinning, and distinct artifact ID
checks continue to run inside `runSupplySnapshotBundle`.

## Offline coverage and limits

Synthetic tests in `packages/evidence/test/supply-bundle-config-source.test.ts`
cover fork/platform selection with colliding opaque references,
same-repository selection and platform fallback, missing platform configuration
on a report tool and on Syft, unknown repository identity and invalid Syft
repository config, preserved snapshot and artifact ID validation, failure of one
report alongside sibling and SBOM success, and cancellation before dispatch.

This adapter does not authenticate repository metadata, fetch configuration, run
live scanners, activate policy, enforce sandbox isolation, verify egress proxy
allowlists, or persist configuration source provenance in a storage schema.
Those guarantees and live runner integration remain open to their respective
owners.
