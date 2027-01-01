# JourneyWise undeclared analytics properties

`observeAnalyticsUndeclaredProperties` checks caller-normalized event emissions
against one `AnalyticsEventInventory`. For known events, it compares each
explicitly named emitted property with the declared names. On a complete
inventory, an extra name is reported as `undeclared-property` with its event,
relative path, and line. A spelling drift is therefore visible at the call
site. Optional declared properties remain valid when omitted.

When the inventory is incomplete, extra names produce `inconclusive` with
`reason: 'incomplete-schema'`: the property may be declared in the unobserved
part of the schema. Unknown events are left to
`checkAnalyticsEventEmissions`, which owns undeclared-event reporting. The
emission validator also continues to own missing required properties and type
mismatches.

An emission marked with `hasDynamicProperties: true` is not treated as a list
of all properties that will exist at runtime. The helper inspects only the
explicit `{ name, type }` entries supplied by normalization; it neither
discovers spread contents nor asserts anything about property values. Explicit
extra names remain useful review signals even at a call site that also has a
dynamic spread.

These observations flag schema drift for review. Extra fields do not by
themselves mean an event was rejected, since analytics consumers may permit
additional fields. This offline helper does not contact an analytics service,
collect values, enforce a blocking policy, or establish extraction coverage.
Inputs are validated against the existing inventory bounds: 1,000 events,
1,000 emissions, and 10,000 declared or emitted properties. Duplicate event,
property, call-site, or emitted-property declarations are rejected. Results
are deterministic and capped at `model_inferred` evidence.
