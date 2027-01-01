# Analytics event name collisions

`compareAnalyticsEventNameCollisions` compares complete `before` and `after`
analytics event site inventories using caller-supplied stable event identities
(`eventId`) and explicit site correspondences (`siteCorrespondences`). A
collision is reported when at least two distinct previously emitted events in
the same explicitly declared `namespace` converge on one static `eventName` in
`after` through unambiguously correlated retained emission sites.

Each collision reports the `namespace`, converged `eventName`, sorted
`eventIds`, and correlated `flows` showing each contributing site's
`beforeEventName` and `before`/`after` source positions. This surfaces event
merges even when all property types continue to validate.

One-to-one renames, harmless name swaps, removed emitters, and identical event
names in separate namespaces do not produce collisions. Dynamic event names,
incomplete inventories, and ambiguous site correspondences (non-unique mappings,
missing sites, multiple sites at one position, or `eventId`/`namespace`
mismatches) emit diagnostics and mark the result `inconclusive`.

Inputs are bounded to 1,000 emission sites per inventory and 1,000 site
correspondences. Identifiers use the analytics identifier format; source
positions use bounded relative POSIX-style paths and positive 1-based line
numbers. Duplicates and malformed inputs are rejected. Output ordering is
deterministic and independent of input order; inputs are not mutated.

All results and diagnostics are capped at `model_inferred` and use source
positions only. This helper performs no telemetry collection, makes no vendor
assumptions, and does not invoke analytics SDKs. It does not infer event
identities or correspondences, inspect application code, or prove inventory
completeness. Runtime wiring, sandbox integration, and any evidence-level
promotion remain open.
