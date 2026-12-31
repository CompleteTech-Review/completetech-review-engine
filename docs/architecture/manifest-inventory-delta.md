# Offline manifest inventory comparison

Refs #828 (`CTR-E15-F26-T02`) and #748 (`CTR-E01-F08-T04`).

Core already checks the [30 specialist declarations](agent-manifest-conformance.md).
The [regression matrix](../evaluation/manifest-regression-matrix.md) already
requires conformance and paired evaluation evidence for each supplied change.
A caller could omit a changed specialist from both the list and the evidence.

Use [`evaluateManifestInventoryDelta`](../../packages/evaluation/src/manifest-inventory-delta.ts)
to derive coverage from two complete snapshots. The function ignores caller
overrides of `changedKeys` and `candidates`. Direct calls to the lower-level
matrix still depend on the caller for coverage.

## Inputs and results

Supply independently verified `baseline` and `candidate` arrays. Each must
contain exactly one row for each of the 30 keys in `AGENT_CATALOG`. Each row has
five fields. Both `key` and `agentId` must equal the canonical specialist key.
`version` identifies the exact manifest revision and `agentVersion` identifies
the release in the recorded configuration. Use the verified content checksum
as `provenanceDigest` (64 lowercase hexadecimal characters), for example the
checksum from a [validated registry record](agent-manifest-registry.md).
The caller must verify the underlying content and use the same checksum
convention on both sides.

- `invalid_inventory` discards the entire comparison. This includes missing,
  duplicate, unknown or remapped keys, malformed identities and different
  checksums for the same key and revision.
- `unchanged` requires two complete, matching inventories and empty evidence
  arrays. No regression comparison ran.
- A change to either revision or release requires evidence, even if the
  checksum stays the same. `passed` requires every derived change to pass.
  `failed` covers missing, unexpected, inconsistent or unsuccessful evidence.

Valid comparisons retain detached baseline and candidate rows in `inventory`
and list `changedKeys` in catalog order. Matrix `entries` retain the matrix's
key order and per-agent diagnostics. A failure before scoring can have no
entries. Always check the overall status.

## Evidence and limits

Supply exactly one candidate conformance result, recorded receipt pair and
independent binding per changed key. Use the matrix binding fields plus
`baselineProvenanceDigest`. The wrapper checks the baseline checksum and
release. The matrix checks the candidate checksum, both revisions, release
attribution, distinct runs and receipt digests. It validates recorded results
and applies the caller's explicit precision policy. A release change that
changes the recorded configuration is `not_comparable`.

The caller must authenticate both snapshots and all evidence, verify tenant
scope and obtain bindings independently of the receipts under test. Supplying
the same stale snapshot twice can hide a change. Digest checks alone cannot
establish provenance or prove execution.

The focused tests shuffle all 30 rows and replay synthetic mock reviews.
They show that leaving out evidence for a second change fails the matrix.
This helper performs no registry writes, provider calls, live CI integration
or branch configuration. Registry and evaluation owners still need to supply
real conformance and [per-agent floor evidence](../evaluation/catalog-floor-coverage.md).
Policy owners select thresholds. Platform owners control required checks on
`main`. Reverting this helper leaves the existing matrix and stored data intact.
