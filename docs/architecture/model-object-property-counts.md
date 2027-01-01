# ModelGuard object property count comparison

`compareModelObjectPropertyCounts` is an internal, offline, deterministic comparison in `@ctr/evidence` for `minProperties` and `maxProperties` on decoded inline object output schemas. It compares the root and retained named object properties. Paths are arrays of property name segments, and diagnostics are ordered by path then code.

## Input assumptions and limits

Inputs must be plain decoded schema objects. Supported schemas contain inline objects with `properties`, optional `required`, `minProperties`, `maxProperties`, and `additionalProperties`, plus primitive leaves (`string`, `number`, `integer`, `boolean`, or `null`). `additionalProperties` is accepted as bounded input but is not interpreted here; its analysis belongs to the separate additional-properties check. References, compositions, arrays, unknown keywords or types, invalid required lists, and object/primitive shape changes on retained paths make the whole comparison inconclusive.

Traversal is bounded to 20,000 nodes, depth 12, width 1,000, and string length 512. Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Counts must be nonnegative safe integers. Inputs are not mutated.

## Semantics and limits

An omitted `minProperties` has effective value zero; an omitted `maxProperties` is unbounded. A minimum is reported when its effective value increases. A maximum is reported when it becomes finite or decreases. Relaxed, removed, unchanged, and newly added child-object bounds do not produce findings. Contradictory bounds, including minimum greater than maximum, return one inconclusive diagnostic without partial findings.

This comparison does not infer whether a schema is satisfiable, validate generated payloads, interpret references or compositions, or duplicate `additionalProperties` analysis. All results remain capped at `model_inferred`. It performs no model, tool, or network calls and makes no CI or runtime validation claim.
