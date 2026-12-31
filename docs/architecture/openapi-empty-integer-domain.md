# OpenAPI integer bounds with no allowed integer

The request number limit and response number bounds comparators accept finite
numeric OpenAPI bounds. For `type: integer`, a numerically ordered interval can
still contain no integer. Before either comparator produces findings, it checks
the effective first and last allowed integer whenever both endpoints are present.
The effective endpoints use ceiling for the lower bound and floor for the upper
bound; an exclusive integral endpoint advances the first integer or retreats the
last integer by one. If the resulting first integer is greater than the last,
the comparison is `inconclusive` with the existing fixed diagnostic. This also
covers adjacent exclusive integer endpoints and fractional intervals such as
`minimum: -1.9, maximum: -1.1`.

Inclusive endpoints are compared directly, so they do not need to be safe
integers. JavaScript's safe integer range (`Number.MIN_SAFE_INTEGER` through
`Number.MAX_SAFE_INTEGER`) is required only when an exclusive integral endpoint
must be advanced or retreated by one. If that adjusted endpoint cannot be
represented safely, the comparison is inconclusive. A single bound cannot make
an interval empty and does not require endpoint arithmetic. `number`
schemas do not use integer-domain checks, so an open interval such as
`exclusiveMinimum: 0, exclusiveMaximum: 1` remains valid for `type: number`.

The comparators check each supported integer property during extraction, before
comparison findings are emitted. An unsupported or empty interval therefore
prevents otherwise valid tightening or widening findings from being returned.
Diagnostics for valid changes retain their documented comparison direction and
the original numeric bound values and exclusivity flags. The check does not
resolve schemas or fetch external documents.
