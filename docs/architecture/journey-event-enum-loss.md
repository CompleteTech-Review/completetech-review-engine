# JourneyWise retained event choice loss

`compareJourneyEventEnumLoss` is an internal, offline `@ctr/evidence` helper
for caller-normalized analytics declarations. It compares exact event and
property names present on both sides. A complete result counts old string
choices absent from the new finite domain and reports primitive type changes
as separate diagnostics. Diagnostics contain event and property coordinates
and counts only; option strings and payloads are never copied to output.

Both inputs must be arrays of unique event declarations. Each declaration must
set `complete: true` and contain a properties array. Event and property names
use the documented ASCII identifier form; property types are one of `string`,
`number`, `integer`, `boolean` or `null`. Choice metadata must be a non-empty
array of strings when present. Duplicate choices are normalized as a set.
Missing choices on a retained property make the whole comparison
`inconclusive`, because an unknown domain cannot establish a removal. Added or
removed events and properties are outside this helper's scope. Inputs allow at
most 10,000 total events, properties and choice entries. Event and property
names must match the documented ASCII identifier form and are at most 128
characters; each choice is at most 512 UTF-16 units.

The result's evidence ceiling is `model_inferred`. Caller normalization and
this static comparison do not prove that the declarations reflect runtime
emissions, that the schema is bound to the right repository revision, or that
the change affects users. Collection, emissions, UI flow execution, shared
exports and live integration are outside this helper.
