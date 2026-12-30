# JourneyWise analytics property loss

Within a retained event, `compareAnalyticsEventSchemas` now compares the sorted
union of declared property names from `before` and `after` instead of iterating
only current properties. Two previously required-property loss cases are
reported separately, each retaining exact `event` and `property` identities and
`evidenceLevel: 'model_inferred'`:

- `removed-required-property`: a property that was `required: true` in `before`
  is absent from the retained event in `after`.
- `property-became-optional`: a property that was `required: true` in `before`
  is still present in `after` with `required: false`.

Deleting a previously optional property emits no diagnostic. Removed events
continue to emit only `removed-event` without duplicate property-level
diagnostics. Optional additions, required additions, optional-to-required
transitions, type changes (`changed-property-type`), and `inconclusive`
handling for incomplete inventories remain unchanged. If a previously required
property both becomes optional and changes type, both
`property-became-optional` and `changed-property-type` are emitted.

Output remains deterministic under input permutation, sorted by exact event and
property names, and inputs are never mutated.

This comparison is structural only. It does not collect analytics, inspect
payload values, infer downstream consumer breakage, emit a blocking decision, or
connect to the JourneyWise runtime or manifest. Integration and any
evidence-level or gating decision remain open.
