# Offline TrustKeeper policy-to-control mapping

Refs #519 (`CTR-E15-F10-T03`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

`mapPolicyControlEvidence` implements the offline ASVS control-mapping step for
already normalized TrustKeeper policy observations. It accepts three separate
inputs:

- `revisions`: independently supplied `policyBundle`, `policyBundleRevision`,
  `standard`, and `standardRevision` identifiers.
- `mappings`: an explicit versioned rule-to-control mapping table containing
  entries keyed by `(policyBundle, policyBundleRevision, standard, standardRevision, ruleId)`.
- `observations`: already normalized `{ ruleId, location }` observations.

## Exact matching and honesty

Associations require an exact match on all five tuple fields: policy bundle,
policy bundle revision, standard, standard revision, and rule identifier.
Version identifiers allow `+` for build metadata and are compared verbatim.
Reused rule IDs across different bundles, bundle revisions, standards, or
standard revisions never alias.

Each observation is assigned one of three honest statuses:

- `mapped`: one or more matching entries agree on the exact same set of control
  identifiers (returned sorted and deduplicated).
- `unmapped`: no entry matches the exact rule and revisions; `controlIds` is
  empty.
- `ambiguous`: two or more matching entries disagree on their control sets;
  `controlIds` is empty and no winner is chosen.

Duplicate observations and exact normalized locations (repository-relative path,
optional line, column, endLine, endColumn) are preserved. Output ordering is
canonicalized so permutations of observations, mapping entries, or control ID
lists produce identical results.

## Bounded output without raw evaluated text

All identifiers are validated against bounded character sets (up to 128
characters; paths up to 512 characters) and invalid inputs throw a fixed error
(`invalid normalized input`) without echoing rejected values. Sparse arrays and
oversized inputs (more than 1,000 observations, 1,000 mapping entries, or 20
controls per mapping entry) are rejected. Unrecognized metadata and raw
evaluated text, policy source, messages, or snippets are ignored and never
copied into the result.

## Caller responsibilities and evidence level

This module performs no policy execution (no OPA/Rego), no signature or digest
verification, no source or network access, no scanner integration, and no UI
changes. It ships no built-in ASVS mapping content.

The caller is responsible for:

1. Running policy evaluation in the pinned Tier 0 sandbox when execution is
   integrated, or declaring the baseline model-only.
2. Authenticating execution provenance and binding normalized observations to
   the reviewed snapshot.
3. Supplying the true policy bundle revision and standard revision independently
   rather than trusting metadata embedded in a report.
4. Supplying and reviewing authoritative rule-to-control mapping tables.

All outputs and the top-level result remain `evidenceLevel: 'model_inferred'`
with `{ source: 'model', tier: 0 }`. This mapping step cannot emit a compliance
verdict or imply that tests, drills, or policy evaluations ran.

## Open items

This internal module does not modify shared exports, manifests, UI, or CI.
Sandbox execution, OPA/Rego integration, Presidio text scanning, verified
provenance binding, and owner-approved ASVS mapping tables remain open and
depend on integration work tracked under #519 and its blockers.
