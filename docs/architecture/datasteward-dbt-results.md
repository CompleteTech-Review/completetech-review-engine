# DataSteward dbt run_results evidence

`assessDataStewardDbtResults` maps a strict, sanitized subset of dbt `run_results`
into the shared `assessDataStewardCi` outcome. The caller supplies an invocation
ID, dbt model and test unique IDs, a current admitted review scope, and an
independently verified association that binds that invocation and test to the
model and finding. The association's `verified` flag is a caller assertion; this
offline helper does not authenticate it or infer a finding from a model name.

Only one result for the exact test unique ID with status `fail` and a positive
failure count reproduces the finding. `error` (including compilation errors),
`warn`, `skipped`, successful statuses, non-test nodes, and repeated target IDs
remain inconclusive. A similarly named test in another package does not match.
Invocation and review scope mismatches are rejected. Results with no verified
association cannot raise the finding's evidence level.

The accepted result object contains only the test unique ID, status, and failure
count. Extra fields are rejected, including sample rows and compiled SQL, and
validation errors never include rejected values. Empty complete and partial
snapshots use the shared fixed card and summary wording; partial snapshots state
that availability is unknown and incomplete.

This is an offline projection. It does not execute dbt, read a warehouse,
authenticate GitHub checks, prove invocation provenance or completeness, admit a
review scope, or establish the association. The caller and integration owners
must provide those guarantees before using its output as CI evidence.
