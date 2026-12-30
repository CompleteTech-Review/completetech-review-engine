# Offline PolicyAudit license policy-to-control mapping

Refs #570 (`CTR-E15-F21-T03`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

`mapLicensePolicyControls` is an internal offline module that associates
already normalized OPA rule outcomes for packages with explicit, versioned
license control mappings. It accepts four inputs:

- `revisions`: independently supplied `policyBundle`, `policyBundleRevision`,
  `standard`, and `standardRevision` identifiers.
- `mappings`: an explicit versioned rule-to-control mapping table keyed by
  `(policyBundle, policyBundleRevision, standard, standardRevision, ruleId)`.
- `provenance`: `{ origin, tool, version, independentlyAttributed }` describing
  where the normalized rule outcomes came from.
- `outcomes`: normalized `{ packageName, packageVersion, ruleId, outcome }`
  entries, where `outcome` is `'matched'`, `'unmatched'`, or `'undefined'`.

## Reuse of `policy-control-mapping`

Revision matching, duplicate collapsing, and conflict handling are delegated
directly to `mapPolicyControlEvidence` in
[policy-control-mapping.md](policy-control-mapping.md):

- Exact 5-tuple matching on policy bundle, policy bundle revision, standard,
  standard revision, and rule identifier. Reused rule IDs across bundles,
  bundle revisions, or standard revisions never alias.
- `mapped`: one or more matching entries agree on the same control ID set
  (returned sorted and deduplicated).
- `unmapped`: no entry matches the exact rule and revisions; `controlIds` is
  empty.
- `ambiguous`: conflicting entries exist for the same tuple; `controlIds` is
  empty and no winner is chosen.

Each outcome is correlated by package name, package version, rule ID, and
outcome value so multiple versions of the same package are preserved separately.
Output ordering is canonicalized by `(packageName, packageVersion, ruleId, outcome)`.

## Evidence ceilings

`policy-control-mapping` keeps its own TrustKeeper `model_inferred` ceiling
intact, exposed as `trustKeeperMappingEvidenceLevel: 'model_inferred'`.

For PolicyAudit outcome observations, only `origin: 'executed'` with
`independentlyAttributed: true` yields `evidenceLevel: 'static_tool'` with
`{ source: 'static_tool', tier: 0 }`. `caller_claimed`, `model_inferred`, and
unattributed `executed` inputs remain `evidenceLevel: 'model_inferred'` with
`{ source: 'model', tier: 0 }`.

## Bounds and exclusions

Identifiers are validated with the same bounded ASCII patterns (up to 128
characters) and invalid inputs throw `invalid normalized input` without echoing
rejected values. Sparse arrays and arrays with more than 1,000 outcomes are
rejected. Unrecognized metadata (including raw output, SPDX expressions, or
caller-asserted verdicts and evidence levels) is dropped.

This module performs no policy execution (no OPA/Rego), no SPDX parsing, no
license approval decisions, no compliance verdicts, no signature or digest
verification, and no file or network access. It is not exported from
`@ctr/evidence`, and sandbox execution is unchanged.
