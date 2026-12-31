# Offline OpenAPI request conditional requirement delta

`compareOpenApiRequestDependentValues` compares caller decoded OpenAPI documents.
It is an internal, narrow structural comparator, not an OpenAPI validator or a
compatibility verdict. It returns versioned `static_tool` evidence for its
supported subset only. Unsupported document or schema forms produce one fixed
`inconclusive` diagnostic. Invalid, cyclic, non-JSON or oversized graphs throw
`invalid or oversized input`.

## Supported subset

Both documents must be OpenAPI `3.1.x` with `paths` and optional plain object
`info`. The bounded path, operation and request body shapes follow
[request properties](openapi-request-properties.md): exact path and lowercase
method identify an operation, and only inline `application/json` object request
schemas participate. The object schema supports `type: object`, optional plain
`properties`, a unique string `required` list, and optional `if` and `then`.
`dependentRequired` is accepted but deliberately not interpreted here; it is a
separate dependency form. References, `else`, compositions and unsupported
schema keywords are not evaluated.

The supported condition is an `if` object with one `required` name and one
`properties` entry. That property is a discriminator only when its name is in
`if.required` and its property schema contains only a primitive JSON `const`.
Its matching `then` object contains only a unique string `required` list. An
equality test without the required guard is ignored. No arbitrary schema
expression is evaluated.

## Comparison semantics

For each operation retained at the same path and method, conditions match by
discriminator name and primitive constant. A field newly required by the
matching `then.required` list produces `new-conditional-request-property`,
including path, method, discriminator, value, property and `static_tool`
evidence. Fields already required unconditionally in that document are removed
from the conditional set. Required list order has no meaning. A newly added
condition, deleted condition, changed constant, deleted operation, or
unsupported request schema produces no delta for that condition. Diagnostics
are deterministically ordered by path, method, discriminator, value and field.

Inputs are not mutated. Both complete decoded values are bounded to 20,000
visited values, depth 12, 1,000 keys or array elements, and 512 UTF-16 units per
string or key. This helper does not resolve references, fetch schemas, establish
runtime behavior, execute tests, or claim broader compatibility. The caller
remains responsible for source authenticity, revision binding, and duplicate
JSON key detection before decoding.
