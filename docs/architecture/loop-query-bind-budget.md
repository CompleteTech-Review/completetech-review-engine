# Loop query bind budget

`compareLoopQueryBindBudget` compares caller-normalized observations for repeated
query sites. Each site supplies a stable function and site identity, source
location, multiplicity, binding strategy, explicit batch size, fixed parameter
count, per-item parameter count, and statement parameter limit. The caller also
supplies one non-negative safe integer item count for both revisions.

For a nonempty workload, peak bound parameters are calculated as fixed
parameters plus parameters per item multiplied by the smaller of the batch size
and actual item count. This covers composite keys when each item expands to
multiple parameters and avoids projecting items that are not present in the
last batch. Zero work has zero peak bound parameters because no statement is
executed. An expanded strategy must state a positive per-item parameter count;
an array strategy uses zero per-item parameters and counts its array binding
among fixed parameters. No database vendor limit is assumed.

The comparator reports a retained site only when the after observation exceeds
its explicitly supplied limit and the before observation did not. The
diagnostic includes both source locations, capacities, calculated peaks, and
excess. A changed batch size affects the projection through the maximum items
in one statement. Exact fits do not exceed the limit.

Incomplete inventories, unknown binding strategies, missing batch arithmetic
inputs or missing explicit limits make the comparison inconclusive. Malformed
counts, locations, identities, duplicate identities, and inconsistent names
are rejected. Inputs and output are bounded to 10,000 sites and diagnostics
are sorted by stable identity, independent of input order. Arithmetic that
would exceed safe integer precision is unavailable and makes the comparison
inconclusive.

Every result is `model_inferred`. This offline helper does not inspect or
execute queries, confirm that caller observations match a driver's behavior,
or verify whether a supplied limit is correct. The caller is responsible for
identity stability, evidence normalization, and supplying the actual driver
binding strategy, workload, and statement parameter limit.
