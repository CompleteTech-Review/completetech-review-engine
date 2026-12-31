# SupplyShield kind-specific CI evidence

`evaluateSupplyShieldFindingCi` connects a validated SupplyShield finding to
the existing offline CI evidence assessment. Callers pass the review scope, an
independently established `{ id, headSha }` finding identity, the structured
SupplyShield finding, and a normalized snapshot. The caller must bind the
identity to the finding through its trusted review context; the observation's
`findingId` is checked against this supplied identity and is never used to
discover or replace it.

The typed path applies the same scope, snapshot completeness, and reproduced
observation checks as `evaluateSupplyShieldCi`. It validates the finding with
`SupplyShieldFindingSchema`, then caps the assessed evidence level using the
kind contract: `vulnerable-dependency` at `static_tool`, `provenance-gap` at
`runtime_verified`, and `upgrade-recommendation` at `model_inferred`. A stronger
observation cannot change the finding kind or imply a different tool ran. The
validated finding is returned with all its other fields intact, alongside the
assessment evidence level, card, and summary.

An incomplete snapshot retains the existing level and reports unknown
availability in both card and summary. Mismatched scope or independently bound
identity is rejected. A complete snapshot with observations that do not match
the finding remains available evidence, but cannot promote that finding. As in
the generic path, callers remain responsible for establishing trusted source
provenance, current head, snapshot completeness, and exact finding correlation.
