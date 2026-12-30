# JourneyWise analytics event emissions check

`checkAnalyticsEventEmissions` checks caller-normalized analytics event
emissions against a single `AnalyticsEventInventory` revision. It reuses the
declaration shape from `packages/evidence/src/analytics-event-delta.ts` without
changing schema comparison behavior.

## Inputs and bounds

- `schema`: an `AnalyticsEventInventory` containing `complete` and event
  declarations (up to 1,000 events and 10,000 total properties).
- `emissions`: normalized call sites (up to 1,000 emissions and 10,000 total
  emitted properties), each with:
  - `event`: exact case-sensitive event identifier.
  - `path`: bounded relative POSIX-style call-site path (1–512 characters; no
    leading slash, drive prefix, backslashes, control characters, empty, `.`, or
    `..` segments).
  - `line`: positive integer line number (1–1,000,000).
  - `properties`: known property `{ name, type }` pairs. Any extra fields such
    as property values are ignored and never retained in diagnostics.
  - `hasDynamicProperties`: explicit boolean indicating whether the call site
    spreads or computes properties dynamically.

Duplicate event declarations, duplicate declared properties, duplicate emitted
properties on one call site, duplicate `(event, path, line)` emissions, invalid
identifiers/types/paths/lines, missing explicit `hasDynamicProperties`, and
oversized inputs are rejected deterministically. Both `schema` and `emissions`
are validated even when `schema.complete` is `false`.

## Diagnostics

- `undeclared-event`: emitted event is absent from a complete schema.
- `missing-required-property`: required property is absent from an emission with
  `hasDynamicProperties: false`.
- `incompatible-property-type`: known emitted property type is not compatible
  with the declared type (exact match after whitespace normalization, or every
  top-level union member of the emitted type is allowed by the declared union).
- `inconclusive`:
  - `reason: 'incomplete-schema'` when `schema.complete` is `false` (emitted at
    the schema level and for each emission whose event is not in the partial
    schema instead of `undeclared-event`).
  - `reason: 'dynamic-properties'` when a required property is absent from an
    emission with `hasDynamicProperties: true` instead of
    `missing-required-property`.

When all required properties are statically present and compatible, a dynamic
spread does not mark the check inconclusive. Optional property omissions are
allowed. Matching events in different files or on different lines in the same
file are checked independently. Diagnostics are sorted deterministically by
exact code-unit order and inputs are never mutated.

## Offline limits

Every result and diagnostic is capped at `model_inferred`. This helper runs
offline on caller-normalized metadata only. It does not execute the target
application, collect user or runtime telemetry, inspect property values, verify
that extraction or normalization covered the full revision, or prove that tests,
builds, or CI checks ran. It is an internal evidence helper and is not wired
into the JourneyWise runtime or manifest. Runtime integration, sandbox tool
wiring, and any evidence-level promotion remain open for owner review.
