# Offline OPA/Rego decision-to-ASVS observation bridge

Refs #519 (`CTR-E15-F10-T03`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

`bridgeRegoDecisionObservations` is an internal offline helper that bridges
already normalized per-rule OPA/Rego decision records to
[`mapPolicyControlEvidence`](policy-control-mapping.md). It accepts four
inputs:

- `revisions`: independently supplied `policyBundle`, `policyBundleRevision`,
  `standard`, and `standardRevision` identifiers.
- `mappings`: an explicit caller-supplied rule-to-control mapping table.
- `inventory`: an explicit `{ policyBundle, policyBundleRevision, ruleIds }`
  list matching `revisions`.
- `decisions`: caller-supplied per-rule decision records with `ruleId`,
  `outcome` (`'violation' | 'clear' | 'undefined' | 'failed'`), optional exact
  `location`, optional `policyBundle` / `policyBundleRevision`, and optional
  `attributed` flag.

## Coverage separation and conflict handling

Each rule in the explicit inventory receives one canonical status in
`coverage` (sorted by `ruleId`):

- `violation`: one or more attributable violation decisions with exact
  normalized source locations. Only these observations are forwarded to
  `mapPolicyControlEvidence`.
- `clear`: one or more clear decisions with no conflicting outcomes.
- `undefined`, `failed`: non-clear evaluation outcomes preserved in
  `unavailableCoverage`.
- `missing`: inventoried rules with no supplied decision record, preserved in
  `unavailableCoverage`.
- `unattributable`: violation decisions explicitly marked `attributed: false`,
  excluded from mapping and preserved in `unavailableCoverage`.
- `conflicting`: duplicate decisions for the same rule that disagree on status
  (for example `violation` and `clear`). No winner is chosen, none are
  forwarded to `mapPolicyControlEvidence`, and the rule is preserved in
  `unavailableCoverage`.

Decisions for rule IDs outside `inventory.ruleIds` are reported in sorted
`unexpectedRuleIds` and are never forwarded to `mapPolicyControlEvidence`.

## Revision matching and evidence ceiling

`inventory.policyBundle` and `inventory.policyBundleRevision` (and any optional
per-decision bundle or revision fields) must match `revisions` exactly; any
mismatch throws `invalid normalized input` without echoing rejected values.
Exact 5-tuple matching across bundle, bundle revision, standard, standard
revision, and rule ID is delegated to `mapPolicyControlEvidence`, so mismatched
bundle or standard revisions produce `unmapped` results rather than aliasing.

All outputs and the top-level result retain `evidenceLevel: 'model_inferred'`
with `{ source: 'model', tier: 0 }`, including when every forwarded violation
maps unambiguously.

## Bounds and exclusions

Identifiers are validated against bounded ASCII patterns (up to 128
characters; paths up to 512 characters). Sparse arrays, duplicate inventory
rule IDs, more than 1,000 inventory rules or decisions, and violation records
missing a valid repository-relative `location` throw `invalid normalized input`.
Extra fields such as raw policy inputs, source text, messages, snippets, or
caller-asserted verdicts and evidence levels are ignored and never copied into
the output.

This module does not interpret arbitrary Rego, invoke OPA, choose a control
mapping table, access files or networks, or issue compliance verdicts. It is
not exported from `@ctr/evidence`.
