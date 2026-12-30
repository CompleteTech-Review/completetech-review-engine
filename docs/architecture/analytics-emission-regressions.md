# JourneyWise analytics emission regressions

`compareAnalyticsEmissionRegressions` evaluates one trusted, caller-normalized
inventory of event emission sites against both an old and a new
`AnalyticsEventInventory`. It delegates both evaluations to
`checkAnalyticsEventEmissions`; it does not modify the schema diff or infer
that an event was sent.

## Fixed call-site inventory

The same `emissions` input is used for both revisions. Each entry represents a
single `(event, relative path, line)` call site and includes its known property
names and types plus an explicit dynamic-property flag. The inventory must be
collected and normalized by the caller for the revision being reviewed. A
duplicate event/path/line entry is rejected by the emissions validator; two
different events at the same path and line remain distinct sites. Input order
does not affect the output.

## Regression matching

Diagnostics are matched by exact call-site path and line, event, property, and
failure kind. Incompatible expected or actual type text is diagnostic detail,
not a separate failure kind. A diagnostic in the new schema that has the same
identity in the old schema is `persistentFailures`; otherwise it is
`newFailures`. Diagnostics that existed before but no longer occur are not
reported as current failures.

This reports newly failing sites for required properties added or tightened,
property type changes, and removed events, while separating problems that
already existed. It does not count schema-diff entries as emission failures:
only the validator's result for each inventoried call site is compared.

## Uncertainty and evidence ceiling

Dynamic properties retain the validator's `inconclusive` diagnostic when a
required property is not statically known. Incomplete schemas retain both the
schema-level and site-level uncertainty diagnostics. Those diagnostics are
matched by the same identity rules, and either inconclusive revision makes the
overall status `inconclusive`; any determinate per-site failures remain
available in the two result lists.

All results remain `model_inferred`. The helper consumes names, types, source
locations, and dynamic-property metadata only. It does not collect analytics
values, execute application code, establish complete extraction coverage, or
claim that any event was sent. It is offline evidence, not runtime validation.
