# SpecTrace Gherkin expected value drift

`analyzeGherkinExpectedValueDrift` is an internal offline helper in
`@ctr/evidence`. It identifies a change in what a requirement-linked
`Scenario Outline` expects for a retained business input.

## Caller contract

Supply `before` and `after` revisions, each with its own `outlines`,
`authorizedTargets` and `inventoryComplete`. The caller authenticates access,
authorizes targets and binds the parsed data to the correct snapshots. Each
[conflicting example outline](gherkin-conflicting-example-outcomes.md) also
carries a caller-assigned stable `id`. Only equal IDs pair outlines. Files,
titles and line numbers may change. IDs must be unique per revision, nonblank
and at most 256 UTF-16 code units long.

Both inventories must be complete. Otherwise the summary reports
`inventoryComplete: false` and the comparison returns no findings, even for
listed targets. This avoids claiming uniqueness when other sources could be
absent. Each retained target must resolve uniquely on both sides with identical
kind, fully scoped identifier and optional source. Extra target fields stay
private.

## Comparison

1. Each revision goes through `analyzeGherkinConflictingExampleOutcomes`.
   Its resolved links come from [usable bindings](gherkin-example-bindings.md)
   and include outline and block references. Malformed blocks and ragged rows
   cannot contribute. A missing classified column or inconsistent header sets
   among usable blocks make that outline incomparable.
2. Both revisions must classify the same nonempty, disjoint sets of input and
   expected column names. Cells are read by name in sorted column order and
   compared exactly, including whitespace and empty strings. JSON arrays keep
   tuple boundaries intact. Unclassified values do not contribute.
3. Rows for one outline, target and input tuple can move between blocks.
   Identical expectations collapse into one group retaining all locations.
   Contradictory expectations in either revision exclude only the affected
   group. New or removed inputs have no counterpart.
4. Each changed expected tuple yields one entry in `drifts` with the outline
   ID, projected target and both lists of file, outline, Examples and row
   coordinates. Locations follow source order. Findings sort by outline ID,
   target kind, identifier and first previous row line. Cell values and step
   text stay internal.

## Bounds and interpretation

The shared analyzer's 10,000-item collection and expansion limits apply per
revision, so at most 10,000 row-to-target links per side can contribute.
Outline locations must be unique within a file, block lines within an outline
and data row lines within a file. A separate 50,000-unit work budget limits
combined input sizes and expansion across blocks, placeholders, references,
rows and cells. Invalid identities or excess work cause a generic error with
no partial result.

All findings and the summary carry `model_inferred`. An empty result does
not establish that expectations are unchanged for unpaired or unsupported
data. The helper neither parses features nor judges assertion correctness.
It performs no network access or scenario execution and provides no evidence
of passing or failing tests. Sandbox integration, package exports and UI
remain unchanged.
