# Preset PR inline integration

`presetPrInlineIntegrationReport` combines the existing combined preset metrics
with `mappedInlineCommentsReport`, supplying both reports the same evaluation
receipts and case-to-PR mappings. Groups join on corpus digest and the full
versioned agent, preset and model identity. Configuration digest coverage must
match across both reports. Duplicate identical receipts remain deduplicated, and
incomplete runs remain visible in the combined group.

The case-based `metrics.inlineCommentsPerPr` is total inline comments divided by
completed evaluation cases. `inlineCommentsPerMappedPr` is total inline comments
divided by distinct mapped pull requests per completed run in that group. Multiple
cases for the same PR within one run count as one mapped PR; the same repository
and PR in another run is a separate denominator entry. The mapped value is only
measured when every completed case has a mapping. Its `inlineCommentCoverage`
names the completed and mapped case counts and the distinct PR count. A measured
zero remains zero. Cost and first-review availability continue to follow their
own component coverage and status fields.

The report is an offline composition of caller-supplied, tenant-isolated evidence.
It does not authenticate evidence, access GitHub, or establish production metrics.
