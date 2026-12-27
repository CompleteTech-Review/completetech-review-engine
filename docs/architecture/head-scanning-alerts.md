# Head code-scanning alerts

`ingestHeadScanningAlerts` accepts an admitted installation, repository and exact
head SHA, a trusted current Security permission observation for that same scope,
an injected read-only source, and a trusted tool registry. The caller must
independently authorize the scope and establish that the permission observation
is current; alert contents cannot grant access. Missing, mismatched or insufficient
permission returns `permission_unavailable` before any source read.

The source must bind each page and each individual instance to the installation,
repository and instance commit. It must enumerate the intended alert set and use
`next: null` only when enumeration is complete. Alert-level recency is not proof
that an instance belongs to the head. Stale instances are ignored; cross-repository
or cross-installation responses are rejected. The source is responsible for
consistent observations across pages and for confirming the commit of each instance.
The function cannot prove that the source has not omitted an instance or changed
between pages.

The reader accepts at most ten pages, 2,000 observations and two MiB of alert
JSON. A repeated cursor or a page limit returns `incomplete` without evidence;
source errors propagate. A complete empty result is distinct from both incomplete
and unavailable permission. Identical replays are deduplicated by repository alert
number, while conflicting current observations for that identity are rejected.
The returned identity preserves installation, repository, alert number and tool ID
for downstream deduplication; it does not establish independence from SARIF uploads
or other evidence sources.

Each current instance is normalized through the existing SARIF conventions with
trusted tool name, version and tier. Unsafe paths and invalid locations are rejected.
The output is static-tool evidence, not a finding or a publication decision. The
caller owns lifecycle, freshness, reconciliation and persistence. No GitHub client,
App permission change, scan, publication or live GitHub test is included. Neither
issue acceptance criterion had a head-alert ingestion implementation before this
change; the synthetic tests cover this offline boundary only.
