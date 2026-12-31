# Offline OpenAPI response link parameter binding loss

`compareOpenApiResponseLinkParameterLoss` compares caller decoded OpenAPI 3.0
or 3.1 documents. It inventories response links by their source operation,
response status, and link name, then resolves each link to a target operation
and records that operation's effective required parameters. It reports removed
bindings that leave a still required target parameter unmapped. A complete
result covers this subset only and is not an API compatibility verdict.

## Supported subset and resolution

Documents contain a plain `paths` object, optional plain `info`, ASCII paths,
and the eight lowercase HTTP method keys. Operations may contain `operationId`,
parameter arrays, and response objects. Responses use `default` or explicit
three digit status codes and may contain `description`, `headers`, `content`,
and `links`. Each link has exactly one of `operationId` or `operationRef`; its
optional `parameters` is a plain map of target parameter names to nonempty
expression strings. Link request body expressions and other link metadata are
accepted but not interpreted.

Operation IDs must resolve uniquely. `operationRef` supports local JSON Pointer
references of the form `#/paths/{escaped-path}/{method}` and must resolve to an
operation in the same supplied document. External references and unresolved or
ambiguous targets make the whole comparison inconclusive. The comparator does
not fetch references. Parameter arrays support inline query, header, path, and
cookie parameters. Path parameters must be required. Path level parameters are
inherited and operation level declarations override matching names and
locations; header names match without case. Duplicate parameters in one array
are inconclusive.

## Comparison and evidence

A link is retained when source path/method, response status, and link name are
unchanged. When its resolved target changes, the comparator emits
`changed-response-link-target` and does not compare bindings across those
targets. For an unchanged target it emits `removed-required-link-parameter-binding`
when a parameter was mapped before, is unmapped now, and remains required by
the target. It emits `new-required-link-target-parameter` separately when the
target gains a required parameter. Added or removed links do not produce
binding-loss findings. Different response statuses keep otherwise identical
link names separate.

Each finding carries source operation, response status, link name, target, and
parameter identity where applicable, with `evidenceLevel: 'static_tool'`.
Diagnostics are sorted deterministically. Link expressions are opaque and are
never evaluated; no assumption is made that clients follow links. Inputs are
not changed.

Both complete decoded inputs are bounded to 20,000 visited values, depth 12,
1,000 keys per object or array entries, and 512 UTF-16 units per string or key.
Unsupported or malformed relevant structures return one `inconclusive`
diagnostic. Cyclic, non JSON, sparse, or oversized input throws the fixed error
`invalid or oversized input`. Callers remain responsible for detecting
duplicate JSON object keys discarded by their parser and associating documents
with the correct revisions. The helper is internal to `@ctr/evidence`; it does
not parse input, resolve external references, make network calls, or establish
runtime client behavior.
