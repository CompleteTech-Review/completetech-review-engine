# OpenAPI response discriminator routing corpus v1

This synthetic corpus evaluates `compareOpenApiResponseDiscriminators` against
explicit discriminator routing changes on retained JSON `oneOf` responses. The
cases cover a removed tag, a tag reassigned to a component already used by an
alias, a renamed discriminator property, and identical discriminator mappings
under separate operations. The same case also spans multiple statuses and media
types. Clean cases cover reordered alternatives and mappings, a newly added
value, and an unchanged operation beside a changed one.

## Matching and score

Each emitted diagnostic is matched one to one against an expected label using
its complete canonical JSON value. The identity includes diagnostic code,
operation path and method, status, canonical media type, and the changed
property or discriminator value together with its old and new routing refs.
Consequently, a correct change reported for the wrong response is both a false
positive and a miss. Extra duplicate diagnostics also count as false positives.
Precision is true positives divided by true positives plus false positives;
recall is true positives divided by true positives plus misses. Clean-case
diagnostics are asserted to be empty.

The current run has four true positives, zero false positives, zero misses,
precision 1.0 and recall 1.0 across three conclusive comparisons. Two separate
cases return `inconclusive`: one uses an implicit mapping and one references an
unresolved target. They are counted separately and are not treated as successful
findings or clean comparisons.

## Limitations

These are independently labeled synthetic JSON documents, not a sample of
production OpenAPI specifications. The comparator only supports its documented
subset: explicit mappings to resolved local component schemas on retained
responses with JSON media types. Removed operations, statuses, or media types,
new discriminator values, semantic changes inside component schemas, and
implicit mapping inference are outside this score. `inconclusive` indicates
unsupported or uncertain input and does not say whether a real API is compatible.
The score is an evaluation result, not an owner-approved quality floor.
