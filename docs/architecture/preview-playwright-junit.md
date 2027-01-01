# Offline preview Playwright JUnit adapter

`normalizePreviewPlaywrightJunit` adapts bounded synthetic Playwright JUnit XML
for Tier 2 evidence. The caller supplies report bytes, a separately confirmed
customer preview identity, the reviewed installation/repository/head scope, and
trusted Tier 2 tool provenance. The adapter checks that the target identity
matches the reviewed scope before parsing any report bytes. A missing, unconfirmed,
or stale target is rejected.

The supported fixture subset is the JUnit XML accepted by `normalizeJunit`: a
`testsuite` or `testsuites` root; nested suites; test cases with required `name`,
optional `classname`, optional file and line; and failure, error, or skipped
outcomes. It inherits suite file attributes and validates optional counters,
structure, UTF-8, depth, element count, byte size and test count using the shared
normalizer. The adapter preserves case order, `classname` and all four case
statuses. Playwright project identity can be carried in `classname`; suite names
that are not represented in normalized cases are not reconstructed.

The returned projection omits failure/error/skip messages and all other raw XML
content. It contains bounded case names, classnames, normalized repository paths
and lines, status counts, tool provenance and an execution state. An interrupted
run is always `incomplete`, even if its reported cases passed. A completed run is
`failed` when any case failed or errored, otherwise `passed` (including a
completed all-skipped report).

This is an offline adapter only. The caller must confirm the customer preview,
authorize environment use, establish execution provenance and bind the reviewed
head. The adapter does not parse Playwright traces, launch a browser, authorize
network access, upload data or promote evidence. The fixture tests establish
normalization behavior only; they do not establish customer execution or live
environment authorization.
