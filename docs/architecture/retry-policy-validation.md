# Offline retry policy validation

`validateRetryPolicies` checks caller-normalized records without reading files or
executing policies. Each policy supplies total `maxAttempts` including the initial
execution, backoff bounds in integer milliseconds, and an explicit list of error
identifiers for which retry is allowed. A positive safe integer is a valid attempt
limit; null is unbounded and invalid. Durations must be nonnegative safe integers,
and the initial bound must not exceed the maximum. Missing fields are unknown.
An empty retry list means the caller explicitly observed no listed retryable errors;
it must not be used to represent an unavailable list.

The caller supplies each error classification as `retryable`, `terminal`, or
`unknown`, not as a raw error message. Error identifiers are bounded symbolic
names, compared exactly and case-sensitively. A terminal entry explicitly listed by
a policy produces a terminal-retry diagnostic even if a conflicting retryable entry
also exists; the conflict and ambiguity are reported separately. No classification
is inferred from names. Missing classifications or source coordinates are unknown.
A missing source cannot be joined to another record. The caller must not infer a
clean result from an empty or incomplete input.

Source coordinates consist of repository and revision identities, a relative path,
and a positive line number. The caller must authenticate and bind these identities,
classifications, and normalized values to the reviewed snapshot. Matching uses both
repository and revision; paths and lines locate the relevant records. Source strings
must be safe identifiers and paths, not secrets or error text. Policies,
classifications, and total policy error entries are each limited to 1,000;
identifiers to 128 characters; and paths to 512. Malformed record shapes are
rejected with a generic error. No inputs are mutated.
Diagnostics contain fixed codes, sanitized source coordinates, `static_tool` as the
ceiling for these offline observations, and the validator's own version constant.
Conflicts and terminal retries link a representative pair of sources. The caller
must not override this version or treat unknown as a passing assessment.

The existing ResilienceGuard manifest already declares the two Tier 0 capabilities.
This helper is not connected to the tool-pack sandbox, package entry point, manifest,
or UI. Framework-specific parsing and extraction, authenticated source binding,
pinned sandbox execution, output ingestion and UI presentation remain integration
work for their owners. It runs no outage simulations, fault injection, drills, load
tests, or live systems. It makes no final review, severity, or approval decision;
reviewers and the product owner retain those decisions. The original specification
sections are unavailable, so the precise interpretation remains subject to owner
review.
