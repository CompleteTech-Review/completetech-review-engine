# Offline ModelGuard array item constants

`compareModelArrayItemConstant` compares explicit primitive `const` constraints
on items of retained inline arrays in decoded ModelGuard object schemas. It
supports string, number, integer, boolean, and null items. The item type must
remain the same, and a present constant must match that primitive type; numeric
zero and boolean false remain distinct values. Missing `const` and `const: null`
are also distinct.

The comparator reports `constant-added`, `constant-removed`, and
`constant-replaced`. Each diagnostic carries an escaped JSON Pointer path to
the array property and the reserved `$item` segment, with no constant value.
Unrelated added or removed properties are ignored, and nested object properties
are compared independently. Results are deterministically sorted and carry
`model_inferred` evidence.

Tuple forms, references, composition keywords, unsupported keywords, malformed
schema shapes, incompatible retained field or item types, and conflicting array
length constraints are inconclusive. Decoded inputs share the array item bounds
ceiling: 20,000 visited values, depth 12, 1,000 keys per object or array
elements, and 512 UTF-16 units per string or key. Cyclic, non-JSON, malformed,
or oversized graphs throw `invalid or oversized input`.

This offline helper does not resolve schemas, validate runtime outputs, call a
model, or establish full compatibility. It never returns literal constants.
