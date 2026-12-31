# JourneyWise required analytics property additions

`compareAnalyticsRequiredPropertyAdditions` compares two caller-normalized
analytics emission inventories across two `AnalyticsEventInventory` revisions.
It delegates validation to `checkAnalyticsEventEmissions` for each applicable
schema and caller inventory. The helper is internal and offline.

## Caller identity and comparison

Each emission includes a stable `siteId` supplied by the caller. The before and
after inventories must contain the same unique site IDs; event, path, line,
property names and types, and dynamic-property metadata are validated by the
existing emissions checker. A site may move to another line or path while
retaining its identity. Duplicate site IDs and incomplete inventories are
rejected. Schema, emission and property bounds remain those of the underlying
checker, and site IDs are limited to 128 identifier characters.

`newObligations` contains diagnostics introduced by evaluating the old caller
inventory against the new schema, excluding diagnostics already present under
the old schema. `newlyProvenOmissions` contains missing-required-property or
dynamic-property uncertainty findings in the after caller inventory at sites
that had no diagnostic in the before inventory under the old schema. This
separates a schema obligation from a still-missing property at a formerly valid
caller. `persistentFailures` reports old findings still present after both
revisions. Matching uses stable site ID, event, property, diagnostic kind and
inconclusive reason; source locations in findings come from the revision being
reported.

Properties shared by unrelated events are evaluated only against their own
event declarations. A site that was already invalid is not called a newly
proven omission. Dynamic spreads remain `inconclusive`; complete or incomplete
schema status is propagated. Results and diagnostics remain `model_inferred`.

## Evidence limits

Inputs contain property names and types, never property values. This helper does
not extract source, run application code, establish inventory completeness,
verify runtime delivery, or claim tests or CI ran. Caller supplied site identity
and extraction quality are not independently verified. Runtime integration,
external tooling, publication and any evidence-level promotion remain outside
this internal change.
