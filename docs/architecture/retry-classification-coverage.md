# Retry classification coverage

`reportRetryClassificationCoverage` compares caller-normalized retry policies and
error classifications. Each taxonomy snapshot declares whether its entries are
complete for one repository and revision. A reference with no matching declaration
is a `missing-taxonomy-entry` only when that same snapshot is marked complete.
Missing completeness evidence, a policy without source coordinates, or an
unscoped matching classification produces `incomplete-evidence`.

Every `retryOn` reference produces its own observation, including repeated names.
Observations retain the error identifier and policy source; matching taxonomy
sources are included for classified, unknown, or contradictory observations.
Matching uses exact error names and both repository and revision. Equal names in
different revisions never satisfy each other's coverage. Output and source lists
are sorted without changing caller inputs.

Statuses distinguish retryable and terminal classifications, a complete taxonomy
missing an entry, incomplete evidence, an explicit `unknown` declaration, and
coexisting retryable and terminal declarations. Duplicate declarations of the
same kind are not contradictory. The existing `validateRetryPolicies` function
continues to own `terminal-retry` diagnostics; this report does not replace or
change that validation.

The caller must authenticate and bind normalized inputs and completeness claims
to the reviewed repository snapshot. This bounded offline projection accepts up
to 1,000 policies, classifications, taxonomy snapshots, and total policy error
references. It uses `static_tool` evidence and does not parse application code,
execute retries, infer provider behavior, or decide severity or approval.
