# dbt snapshot key grain comparison

`compareDbtSnapshotKeyGrain` is an internal offline comparator over caller-normalized snapshot identities, source candidate keys, and explicit source-to-snapshot column mappings. Candidate keys are supplied independently for the before and after source revisions; the comparator does not infer uniqueness from names, SQL, or rows. A source key is covered only when every key column maps to a column in the retained snapshot identity.

A finding is emitted only when complete before and after grain evidence shows at least one previously covered key and no currently covered key. Missing or incomplete grain evidence produces a diagnostic and suppresses the comparison. Alternative candidate keys that still fit the retained snapshot identity prevent a finding. Candidate key column order does not affect coverage or diagnostic order, and findings are sorted by dbt `unique_id`.

Inputs are bounded to 1,000 snapshots, keys, and mappings per side, and 256 columns per identity or key. Column names are normalized identifiers. The result is always `model_inferred`; it describes only supplied metadata and does not establish actual uniqueness, inspect query rows, parse dbt projects, execute sandboxed code, change policy, or perform live integration. Callers remain responsible for source-key trust and evidence completeness.
