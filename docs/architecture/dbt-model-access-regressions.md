# dbt model access regressions

`compareDbtModelAccessRegressions` compares caller-resolved model records and direct `ref` edges in two snapshots. It joins only edges with the same consumer and target in both snapshots, so removed dependencies do not produce access regressions. A finding requires a retained target to move from `public` or `protected` to `private` while a surviving consumer is outside the target's project and group.

The caller supplies each model's project identity, explicit access mode, and group name when available. Group names are compared only within the target project; identical names in separate projects do not confer access. The caller also supplies the source file and line for each edge, which the finding preserves. Missing model records and missing group identity for a private target are diagnostics, not guessed results. Inputs and source coordinates are bounded, duplicate model identities or edges are rejected, and findings and diagnostics are sorted deterministically.

Evidence is capped at `model_inferred`. This helper does not parse SQL, expand package configuration, resolve access defaults, or report runtime compilation results. It does not establish that dbt compilation or execution succeeded.
