# APIShield normalized JUnit replay

The worker adapter `replayApiShieldJunit` bridges `@ctr/evidence`'s
`normalizeJunit` output to `@ctr/review`'s `evaluateApiShieldCi` contract. It
accepts an already authorized review scope, findings carrying their own head,
normalized report records, and explicit links from a report ID and zero-based
case index to a finding ID. Report IDs must be unique; a case can have at most
one attribution. Repeated case names in different suites are safe because
attribution uses the index in a specific normalized report. Names, paths, lines,
annotations and report messages never create or alter a link.

The adapter independently checks installation, repository and head on every
report, checks every finding's head against the reviewed head, and requires the
declared tool to match the normalized report tool (`schemathesis`, `pact` or
`newman`). It passes only explicit linked test outcomes to the evaluator. A
failed test can raise a finding to `test_reproduced`; passed and skipped tests
can indicate a match but cannot raise its level. Error cases and cases without a
valid link to a current finding are returned as separate `errors` and
`unmatched` indexes. Tier 0 reports do not produce APIShield evidence.

Inputs must come from a trusted integration. The integration is responsible for
authenticating the installation, repository and immutable head, confirming tool
execution and report completeness, and authoritatively assigning report IDs and
case-to-finding links. The normalized JUnit assumptions and accepted XML subset
are documented in [test and coverage normalizers](test-and-coverage-normalizers.md).
The adapter presents no report messages, preventing runner-provided text from
entering evaluation cards or summaries.

This is an offline worker adapter only. It does not ingest live uploads, execute
Schemathesis, Pact or Newman, or promote runtime evidence. Upload admission,
tool execution and production runtime promotion remain separate integrations.
