# Offline ModelGuard dictionary string value lengths

`compareModelMapValueLength` compares a bounded subset of caller-decoded object
schemas. It follows declared object properties to find dictionaries and compares
string bounds only when the same object retains an inline string-valued
`additionalProperties` schema in both revisions. Named sibling properties are
validated as part of the schema but their string bounds do not produce findings.
Paths are arrays of property-name segments, so property punctuation cannot
collide with a nested path.

For retained string values, a larger `minLength` produces
`increased-map-value-min-length`; a smaller finite `maxLength` produces
`decreased-map-value-max-length`. An omitted minimum is zero and an omitted
maximum is unbounded (`null` when a finite maximum is newly added). Equal and
looser bounds, including removing a maximum, produce no diagnostic. Results are
ordered by path, then minimum before maximum. All results carry
`model_inferred` evidence and validator version `1.0.0`.

The supported value schema is inline `type: string` with only optional
`minLength` and `maxLength`. Limits must be safe nonnegative integers and a
minimum cannot exceed a maximum. Other inline primitive map value schemas are
accepted but not compared. Declared object properties and nested objects are
supported. Pattern properties and other unsupported object keywords, references,
compositions, malformed required lists, and unsupported additional-properties
schemas make the entire comparison inconclusive without partial diagnostics.
This avoids conclusions when a schema changes which keys are selected by a
dictionary.

Inputs are limited to 20,000 visited values, depth 12, 1,000 keys per object or
array elements, and 512 UTF-16 units per string or key. Cyclic, non-JSON,
malformed, or oversized inputs are inconclusive. The helper is internal and
offline: it makes no provider calls and does not establish full schema
compatibility. Duplicate JSON keys lost during caller-side decoding cannot be
detected. Focused verification uses
`packages/evidence/test/model-map-value-length.test.ts`.
