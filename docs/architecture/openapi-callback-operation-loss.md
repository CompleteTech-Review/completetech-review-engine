# Offline OpenAPI callback operation loss

`compareOpenApiCallbackOperationLoss(before, after)` reports explicit callback
methods removed from retained parent operations. It is internal to
`@ctr/evidence` and covers one part of APIShield's OpenAPI comparison (#509).

## Input contract

The caller supplies two normalized inventories. For example, this inventory
declares a callback with one explicit method.

```json
{
  "openapi": "3.1.0",
  "complete": true,
  "resolved": true,
  "paths": {
    "/subscriptions": {
      "post": {
        "location": { "path": "api/paths.yaml", "line": 8, "column": 5 },
        "callbacks": {
          "notify": {
            "{$request.body#/callbackUrl}": {
              "post": {
                "location": { "path": "api/callbacks.yaml", "line": 20, "column": 5 }
              }
            }
          }
        }
      }
    }
  }
}
```

Use OpenAPI 3.0.x or 3.1.x. Each inventory must include every parent operation
in scope and all of its explicit callback methods. Supply `callbacks: {}` for
a parent known to have none. The caller must resolve references before
comparison, preserve original declaration locations across files, and detect
duplicate map keys before decoding discards them. Set `complete` and `resolved`
to true only when those guarantees hold for the entire inventory.

- Paths start with `/` and contain ASCII letters, digits or `_ . / { } ~ -`.
  Both method maps support `get`, `put`, `post`, `delete`, `options`, `head`,
  `patch` and `trace`, in that order.
- Callback names use 1–128 ASCII letters, digits or `_ . -`. Expressions are
  nonblank literal keys without control characters or lone surrogates.
  The helper never evaluates expressions, follows URLs or invokes callbacks.
- Each location has a canonical repository-relative path and positive,
  one-based safe integer line and column numbers.

## Results and limits

The helper matches exact path and parent method, then case-sensitive callback
name, expression text and nested method. It does no URL or template
normalization. Each missing tuple produces a `removed-callback-operation`
diagnostic with the original method's `beforeLocation` and the retained
parent's `afterParentLocation`. Removing the whole callback reports each lost
method. Renaming an expression loses the old binding even if the new one
looks equivalent. Additions and location changes produce no diagnostics.
[Operation delta](openapi-operation-delta.md) covers removed parents separately.

Results follow path, parent method, callback name, expression and nested
method order. Text keys sort by UTF-16 code unit and methods use the order
above. A `complete` result covers only this comparison. If either inventory
lacks required fields, contains an unresolved reference, has extra fields or
otherwise falls outside the supported shape, the sole diagnostic is
`inconclusive`. No partial loss findings survive.

Each input allows up to 20,000 visited values, depth 12 from root depth zero,
1,000 keys per object or elements per array and 512 UTF-16 units per key or
string. Bounds include unsupported fields. Cycles, sparse arrays, accessors,
other non-JSON values and oversized inputs throw `invalid or oversized input`.

The `static_tool` label is an evidence ceiling. Callers must independently
verify provenance, repository and revisions. This comparison cannot prove
compatibility, callback delivery or client impact. It runs no external tools,
tests or drills and changes no public exports or blocking decisions.
