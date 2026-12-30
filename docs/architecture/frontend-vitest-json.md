# FrontendForge executed Vitest JSON evidence

`evaluateFrontendCi` accepts a complete snapshot containing normalized JUnit or
Vitest JSON reports. A report is eligible only when its installation, repository
and head SHA match the snapshot, its normalized tier is 1 or 2, and its provenance
identifies executed test evidence. Vitest input is normalized with
`normalizeToolJson` using trusted `origin: 'executed'`; the JSON bytes do not attest
that execution happened. The caller is responsible for authorization, provenance,
head freshness and independently verifying the report-to-finding relationship.

Matches identify a report and a result index. Names and paths do not correlate
assertions, so duplicate test names in different files remain distinct. For
Vitest, only a linked result with status `failed` can raise a model-inferred or
static-tool finding to `test_reproduced`. Skipped and todo results, passing
assertions, suite-level errors, and failures elsewhere in the report cannot
promote it. JUnit retains its linked failed or errored case behavior. Existing
`test_reproduced` and `runtime_verified` levels remain unchanged.

Malformed links, unknown IDs, out-of-range indexes, ineligible provenance and
cross-scope reports are rejected. A complete snapshot with no FrontendForge or
other CI evidence says `No CI evidence available.` in both its card and summary;
an incomplete snapshot is rejected and cannot establish absence.

This is an offline projection over normalized inputs. It does not accept uploads,
run tests, verify GitHub jobs, or export shared evidence. Synthetic bytes exercise
the real JSON normalizer in the focused suite. Owner selection of trusted jobs and
diagnostic fields remains an external decision from issue #506.
