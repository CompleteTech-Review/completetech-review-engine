# TestPilot property failure replay order

`evaluateTestPilotPropertyFailures` produces the same property evidence list for
equivalent normalized Hypothesis and fast-check snapshots regardless of record
arrival order. It first selects the latest attempt for each exact
`(tool, suiteId, caseId)` identity by run sequence and then attempt number. It
orders those selected records by tool, suite ID and case ID using exact
code-unit string comparison. Opaque identifiers are preserved as supplied, and
the caller's finding order is retained by the CI projection.

Identical duplicate attempt records are deduplicated. Conflicting records for
the same exact attempt or for the same tool, suite, case, run sequence and
attempt remain invalid, including when records arrive in the opposite order.
The stable evidence ordering does not change classification, evidence identity
generation, promotion rules or counterexample handling.

The replay tests compare the complete projection, including evidence IDs,
promotion flags, cards and summary, across reordered suites, runs, cases and
attempts. They also use an independent latest-attempt oracle for both tools,
exercise retries and superseded failures, unattested observations, duplicate
property names and exact duplicates, and check ambiguous sequence conflicts in
both arrival orders.
