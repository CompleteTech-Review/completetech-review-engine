# Analytics event required value source comparison

`compareAnalyticsEventRequiredValueSources` compares two caller-declared inventories
for retained journey transitions. Each inventory lists event versions and property
declarations, plus transitions identified by route and name. A transition declares
its available UI state field names and the bindings for each event version and
event. A binding is an explicit field reference with a declared type, a constant
with a declared type and scalar value, or an unknown expression.

The comparator reports `required-binding-source-missing` when a required property
keeps its name and type in the same event version, the same transition previously
bound it to an available field of a compatible declared type, and its current
field reference is absent from that transition's available UI fields. The
diagnostic identifies event version, event, route, transition, property and missing
field. A renamed field with an updated binding is valid. Optional properties are
not reported. Constants such as `0`, `false` and `""` are explicit values and are
not confused with absent fields.

Unknown expressions produce an `inconclusive` diagnostic because the module never
evaluates code. If either inventory is partial, comparison returns inconclusive
without inferring findings from the partial data. Inputs are validated and not
mutated; literal values are never copied into diagnostics. Results stay at
`model_inferred` because inventories and provenance are supplied by the caller.

This is an offline structural comparison. It does not extract inventories from
source code, establish that declared UI state exists at runtime, validate field
value types against runtime values, execute expressions, inspect customer data,
or connect to JourneyWise or GitHub. Callers remain responsible for truthful,
complete declarations and provenance.
