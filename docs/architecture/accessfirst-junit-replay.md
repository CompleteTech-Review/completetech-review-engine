# AccessFirst Playwright JUnit replay

The worker adapter `replayAccessFirstPlaywrightJunit` connects `@ctr/evidence`'s
`normalizeJunit` output to `@ctr/review`'s `assessAccessFirstPlaywrightJunit`.
It accepts an independently authorized installation, repository and head scope,
findings carrying that same scope, normalized Tier 1 reports, and verified links
from a report ID plus zero-based normalized case index to a finding, rule and
target. Its required `complete` boolean tells the assessor whether the supplied
report inventory is complete: `false` keeps missing evidence availability
unknown, including when no reports were supplied. Report IDs and case
associations must be unique. Indexes come from the
complete normalized `testCases` array, so repeated names in different suites and
skips before a failing case keep their original positions.

Only the `playwright-keyboard-focus` tool is accepted. A normalized infrastructure
error remains visible in the returned error indexes and is projected as a skipped
case to the assessor, so it cannot reproduce a keyboard or focus failure. Passed
and skipped cases do not promote evidence. The assessor requires an exact finding
rule and target association, keeps semantics and ARIA within their existing
evidence ceilings, and returns card and summary text without JUnit failure
messages.

This adapter is an internal offline projection. Its caller must authenticate the
installation, repository and immutable head, attest Tier 1 execution, determine
and pass report completeness, and independently verify each rule and target association.
It does not parse uploads, run browsers, authenticate live reports, or perform
uploads. Production ingestion and those provenance decisions remain open for the
integration owner.
