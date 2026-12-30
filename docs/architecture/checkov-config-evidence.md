# Offline Checkov configuration evidence

`projectCheckovConfigEvidence` accepts a bounded normalized JSON report, trusted
execution metadata, an expected revision, and an explicit inventory of
repository-relative changed line ranges. The report revision and the execution
revision must both equal the expected revision. The execution metadata supplies the
Checkov tool version and whether that version was pinned by the trusted execution
boundary. Failed checks receive located evidence only when that pin is present.

The normalized report has a `revision`, a boolean `complete`, and a `checks` array.
Each check contains `checkId`, `resource`, `path`, inclusive `startLine` and
`endLine`, and a status of `FAILED`, `PASSED` or `SKIPPED`. Optional `parserErrors`
records parser-level problems. This small input contract keeps provider-specific
Checkov JSON parsing outside the projection helper. Failed checks are matched by
exact path and span overlap with the changed lines. Checks in inventoried files
outside changed lines are `unchanged`; paths outside the inventory are
`uncorrelated`. Identical observations are deduplicated and results are sorted
deterministically.

Skipped checks, parser errors, malformed check records, incomplete reports, and
unpinned execution are surfaced as coverage gaps. A malformed JSON document returns
no observations and a parse-error gap. Revision mismatches are rejected. The
projection copies only the rule ID, resource identity, repository path, line range,
correlation and `static_tool` evidence level. Free-form report fields, including
configuration snippets and parser messages, are discarded.

Inputs are limited to 4 MiB, 24 JSON nesting levels, 5,000 inventory files,
200,000 changed ranges, and 20,000 checks. Paths and line ranges use the shared
changed-line validator. This helper does not invoke Checkov, parse native Checkov
output, establish trusted provenance or snapshot binding, or prove that any
infrastructure was deployed or tested. `static_tool` is the evidence ceiling; it
does not establish runtime behavior, security, or compliance. Runtime wiring,
manifests and UI integration remain outside this helper.
