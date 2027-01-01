# Retry attempts by error category

`compareRetryPerErrorAttempts` compares two caller-normalized snapshots from
distinct revisions. Each snapshot declares whether its category inventory is
complete, one explicit default attempt limit, and at most 1,000 uniquely named
error categories. A category is explicitly `retryable`, `terminal`, or `unknown`;
an optional override replaces the declared default for that category. Limits
are positive safe integers counting total executions, including the initial
execution. Every default and override carries a revision-bound source location.

For categories present and classified as retryable in both complete snapshots,
the effective limit is the category override when present and the declared
default otherwise. The helper reports only a strictly higher head effective
limit. It records both governing rule locations, which makes removal of a lower
override visible even when the defaults stayed the same. Tightening, equal
limits, renamed or newly retryable categories, and categories not retryable at
both revisions do not produce an increase.

Unknown classifications are retained as input and are never treated as
retryable or terminal. Incomplete inventories suppress comparisons because
absence and identity cannot be established. Duplicate category mappings,
missing or invalid defaults, invalid override limits, malformed locations,
and mixed or identical revision bindings are rejected with a generic error;
the caller must normalize a single unambiguous governing rule for each category.
The caller is responsible for authenticating and binding snapshots, categories,
and source locations to the intended revisions and for establishing inventory
completeness.

This internal `@ctr/evidence` helper reports caller-supplied static evidence at
the `static_tool` ceiling. It does not extract taxonomies, infer precedence,
execute retries, or attest that tests, runtime behavior, or live systems were
observed. The runtime retry policy is unchanged.
