# Offline browser support check

`checkBrowserSupport` compares caller-normalized changed feature uses with an explicit
list of already resolved browser/version targets and a versioned offline support table.
It neither extracts uses nor resolves Browserslist queries. Feature, browser and version
identifiers are compared exactly and case-sensitively; versions are opaque strings, not
ranges or numbers. Each use and target produces a diagnostic, preserving its source
coordinates. Repeated uses are retained. A missing target list produces an unknown per
use, and an empty use list does not establish that no features are affected.

A matching entry reports supported, unsupported, partial or unknown. Any flags on a
supported entry make it partial; flags on other entries are retained. Flags are bounded
symbolic identifiers supplied by the caller, not free-text explanations. Missing table,
revision or entry is unknown; conflicting duplicate entries are unknown, while identical
entries are equivalent. Reasons are stable codes. No policy, fallback, severity or
browser behavior is inferred. Diagnostics and provenance are separate; provenance carries
the validator version, table revision and `static_tool` evidence ceiling.

Inputs are bounded to 1,000 uses, targets and table entries, 10,000 use/target results,
32 flags per entry, 128-character symbolic identifiers and 512-character relative paths.
Malformed inputs are rejected with a generic error, and extra fields are not copied.
The caller must authorize and bind sources to the reviewed snapshot, supply complete
resolved targets, and authenticate the table, its revision and semantics. A revision
string is a claim, not proof of origin or freshness. Unknown and empty results are not
proof of compatibility. All fixtures are synthetic.

The existing PlatformScout manifest and review contract already describe Tier 0
capabilities and the static evidence ceiling. This helper is not exported through the
package entry point, integrated with the sandbox or UI, or supplied with a real support
dataset. Runtime owners must provide pinned tools and data, trusted extraction, source
binding and integration. No browser execution, CI ingestion or live service is exercised;
no tests or drills are claimed. The issue's sandbox-or-model-only manifest acceptance
criterion remains open for its owners, as does end-to-end validation. The original
specification sections are unavailable and the interpretation requires owner review.
