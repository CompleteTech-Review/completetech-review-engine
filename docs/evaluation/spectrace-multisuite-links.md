# SpecTrace multi-suite CI link exercise

This offline exercise runs the JUnit normalizer and `evaluateSpecTraceCi` over a
synthetic multi-suite report. Two cases share a display name; additional cases
are skipped and errored, and an XML name and failure message contain text that
looks like an invariant ID. An explicit mapping fixture, treated as separate
trusted input, links only report-local test index 1 to `invoice-total`.

The exercise verifies that only the linked failed Tier 1 test promotes
`invoice-total` to `test_reproduced`. A second report also has test index 1,
but its case is skipped, so that report-local index does not inherit the first
report's outcome or promote its separately linked invariant. Existing
`runtime_verified` evidence remains intact. Repeated display names, XML names,
messages, skipped cases and errors create no mapping on their own.

With the head SHA held constant, changing tenant, repository or installation
independently causes scope rejection. The card and summary distinguish an empty
complete snapshot (`No CI evidence available.`) from a complete report containing
only skipped tests (`CI evidence available.`); neither skipped-only evidence nor
the XML text promotes a finding.

The mapping assumption is that an authenticated, separately trusted source
provides unique indexes into each normalized report and binds those links to the
same tenant, installation, repository and reviewed head. Test order and mapping
correctness therefore depend on that source's contract. This synthetic test
does not validate external producers, authenticate customer uploads, prove test
execution or report completeness, or establish live freshness.
