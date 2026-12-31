# Retry cancellation contract

`assessRetryCancellationContract` joins caller-normalized cancellation classes to
retry rules for the same operation. A terminal timeout or other non-cancellation
classification is outside the result. The operation is part of the join key, so
identical class names in unrelated operations remain independent.

Rules use an exact class name or `null` for a caller-resolved catch-all. An exact
rule takes precedence over the catch-all, regardless of input order. This lets an
exact exclusion override a retry default; if that exclusion is absent, the default
applies. Conflicting rules at the selected precedence, a rule marked unresolved,
missing source locations, unknown or conflicting classifications, and absent
applicable rules produce `unknown`. Lower-precedence catch-all conflicts do not
change an exact rule's result. A retry action with `maxAttempts: 1` produces
`no-retry` with the single-attempt reason. An omitted attempt limit does not cap
otherwise explicit retry behavior.

Checks are sorted by operation and class name. Rule and classification locations
are sanitized to repository, revision, relative path, and positive line number.
Inputs are not modified and extra fields are not copied. Input lists are limited to
1,000 rules and 1,000 classifications; identifiers are at most 128 characters and
paths at most 512. Invalid shapes and out-of-bound inputs are rejected with a
generic error. Results include validator version `1.0.0` and `static_tool` evidence.

This helper consumes bounded offline normalized inputs. It does not parse source,
resolve dynamic policy code, prescribe a universal error classification, execute
handlers, or establish that supplied inventories, classifications, locations, or
completeness claims are accurate. The caller must bind them to the reviewed
snapshot. `static_tool` is an evidence ceiling, not proof of execution. Runtime
behavior and authenticated extraction remain outside this result.
