# Offline OpenAPI operationId delta

`compareOpenApiOperationIds` compares caller-decoded OpenAPI 3.0.x or 3.1.x
objects. Operations match by their exact path string and one of the eight
lowercase method keys, following `compareOpenApiOperations`; an identifier never
serves as operation identity. The helper reports an explicit `operationId` that
was removed or changed on a retained operation. It also reports every coordinate
using an ID when that ID becomes duplicated in the reviewed document and was not
already duplicated in the base document. New operations and newly named IDs on
previously unnamed operations are outside the comparison. Removed HTTP operations
remain the responsibility of `compareOpenApiOperations`.

The accepted input is the same narrow, bounded decoded-document subset described
in [openapi-operation-delta.md](openapi-operation-delta.md): only supported root,
path-item, operation, and inline parameter fields; exact path and method matching;
optional string IDs up to 128 characters; no reference resolution. Unsupported,
incomplete, malformed or unresolved input yields one fixed `inconclusive`
diagnostic and no conclusions. Oversized, cyclic, or non-JSON input throws the
fixed `invalid or oversized input` error. Diagnostics are deterministic, include
the affected path and method, do not echo unrelated input, and have `static_tool`
as their evidence ceiling.

An operationId change can affect generated client method names, but it does not
by itself establish a client break. Generators may ignore IDs, apply their own
normalization or collision rules, and produce different output across versions
or configurations. This helper does not run a generator, compare generated
clients, resolve references, validate full OpenAPI conformance, authenticate
provenance, or establish runtime compatibility. The caller must supply complete,
trustworthy documents and assess the relevant generator behavior separately.
This internal offline helper is not wired to shared exports, tools, CI, or live
systems, and it makes no claim that those systems ran.
