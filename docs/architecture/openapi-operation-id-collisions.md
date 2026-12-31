# Offline OpenAPI operation ID collisions

`compareOpenApiOperationIdCollisions(before, after)` compares two decoded
OpenAPI documents for APIShield (#509). The existing
[operation ID delta](openapi-operation-id-delta.md) reports ID changes and
removals on retained operations and individual locations for newly duplicated
IDs. This internal helper groups witnesses by ID and also detects new members
of existing duplicate groups.

## Comparing owners

For each document, the helper indexes every explicit `operationId` under
`paths` by its exact string, including case, whitespace and the empty string.
An operation without an ID contributes nothing. Each owner is an exact path
and lowercase HTTP method pair.

For example, moving `read` from `GET /a` to `POST /b` leaves a single owner
and produces no finding. Keeping both owners produces one finding. Adding
`GET /c` later produces another finding that identifies the new member.

| Before              | After                                 | Diagnostic                             |
| ------------------- | ------------------------------------- | -------------------------------------- |
| Zero or one owner   | At least two owners                   | `new-operation-id-collision`           |
| At least two owners | At least two, including a new member  | `operation-id-collision-members-added` |
| Any group           | Zero or one owner                     | None                                   |
| At least two owners | Same members or a subset of the group | None                                   |

Membership matters even if other owners leave in the same edit. Both codes
include `operationId` and all current owners in `operations`. The second also
lists just the new owners in `addedOperations`. Each witness contains only
`path` and `method`. Diagnostics sort by ID and witnesses sort by path, both
in UTF-16 code unit order. Within a path the order is `get`, `put`, `post`,
`delete`, `options`, `head`, `patch`, `trace`. Reordering input keys has no
effect. Inputs remain unchanged.

## Scope and limits

The helper follows the [operation delta subset](openapi-operation-delta.md)
for OpenAPI 3.0.x and 3.1.x, path syntax, inline parameters and optional
string IDs up to 128 UTF-16 units. It also accepts lowercase `x-` extensions
on the document, paths object, path items, operations and parameters.
Extensions, `info`, response contents and parameter schema contents count
toward input limits but never supply owners.

Unsupported structures in either document, including unresolved path items,
callbacks, webhooks or malformed IDs, yield `inconclusive` with just
`{ code: 'inconclusive' }`. The helper resolves no references. It checks
both documents before comparison. Each allows 20,000 visited values, depth
12 from a root at depth zero, 1,000 keys per plain object or elements per
dense array, and 512 UTF-16 units per key or string. Cyclic, non-JSON or
oversized inputs throw `invalid or oversized input`. Callers must supply
complete documents and detect duplicate keys during decoding.

A `complete` result covers only the supported operations. Findings carry
at most `static_tool` evidence. They establish neither generated client
names nor runtime compatibility. The caller must verify provenance and
revision binding. This helper has no shared export or sandbox, network,
CI or UI integration. It makes no claim that tools or live tests ran.
