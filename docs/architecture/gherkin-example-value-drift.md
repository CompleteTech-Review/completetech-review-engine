# Gherkin example value drift

`detectGherkinExampleValueDrift` compares caller-parsed base and head snapshots
inside `@ctr/evidence`. It reuses the outline step and requirement reference
conventions from `gherkin-example-bindings`, with explicit stable identities on
each `Examples` block and data row. Row identity is scoped by feature path,
block identity, and normalized requirement reference; duplicate matches are
reported as incomplete rather than guessed. Identical row names in different
blocks remain distinct.

Only placeholder names consumed by scenario steps are compared. Each name is
resolved by exact header text independently in each snapshot, so header order
may change. Unused columns are ignored. Findings include the head location,
requirement, row identity, and changed placeholder names; raw cell values are
never copied. Deleted rows are omitted for the existing coverage check to
handle. Missing or duplicate bindings, malformed rows, and ambiguous identities
make the result incomplete, distinct from clean results and results containing
findings.

The helper is bounded to 10,000 entries per input collection, deterministic,
offline, and internal. Results are capped at `model_inferred`; the comparison
does not establish that scenarios ran or that behavior is correct. Callers must
parse both snapshots, assign stable block and row identities, normalize
requirement references, and bind snapshots to the same repository context.
