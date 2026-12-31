# APIShield response property contract corpus v1

This offline evaluation replays the fictional Inventory API response pairs through
`compareOpenApiResponseProperties` and `compareOpenApiResponseTypes`. The seeded
pair covers a required property becoming optional, a required property disappearing,
primitive type changes on retained properties, an unrelated addition, an unchanged
sibling status, and `get` and `post` operations sharing `/items`. The `get` property
`count` changes both requiredness and primitive type, and each comparator has its own
independent labels. A response schema reference is an incomplete control and is
excluded from complete-case metrics.

Labels match the full diagnostic identity, including path, method, status, property
or field, and change details. The replay checks that changing a status in a label
counts as one false positive and one miss even though the number of findings is
unchanged.

## Local replay result

The Vitest replay reports the following local complete-case scores:

| Comparator                   | True positives | Extras | Misses | Precision | Recall |
| ---------------------------- | -------------: | -----: | -----: | --------: | -----: |
| Required response properties |              2 |      0 |      0 |       1.0 |    1.0 |
| Response primitive types     |              2 |      0 |      0 |       1.0 |    1.0 |

One incomplete case is tracked separately and is not included in either score. These
numbers describe only this small local fictional fixture and replay. They do not
establish general API compatibility, an external evaluation result, or an evaluation
floor.
