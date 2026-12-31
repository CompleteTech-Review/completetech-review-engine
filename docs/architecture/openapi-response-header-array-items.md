# OpenAPI response header array item enums

`compareOpenApiResponseHeaderArrayItems(before, after)` is an internal,
offline helper in `@ctr/evidence`. It compares two caller-decoded documents.
A client that handles a fixed set of strings may encounter a new member
when the contract widens. The comparison cannot establish what a server
actually sends or how a client responds. Evidence is capped at `static_tool`.

## What counts as a change

Match the exact path, lowercase HTTP method and explicit three-digit status
before folding ASCII header names to lowercase. For example, `X-States` on
`GET /orders` at `200` matches `x-states` at that same status. A declaration
at `409` has its own independent set. Operation IDs do not affect matching.
Added or removed operations, statuses and headers produce no finding.

Only a previously finite `schema.items.enum` can yield a finding. Compare
member strings exactly, including case. Each finding includes `path`,
`method`, `status`, lowercase `header`, `beforeCount` and `evidenceLevel`.

- `expanded-response-header-array-item-enum` includes `afterCount`, the
  exact `addedCount` and sorted `addedValues` from the new enum. Replacing
  one member with another counts as one addition even if both sets have
  the same size. Reordering, narrowing and unchanged sets produce no finding.
- `removed-response-header-array-item-enum` means the inline string item
  schema remains but its enum is absent. There is no finite count of new
  values. A missing item schema makes the comparison inconclusive.

Findings sort by path, method, status and folded header in code-unit order.
Each finding lists at most 100 additions and sets `valuesTruncated: true`
if more exist. Results include at most 200 findings and set `truncated: true`
if more exist. Examples, descriptions and schema objects never enter the
output. Inputs are unchanged.

## Supported subset

- OpenAPI 3.0.x and 3.1.x documents have `paths` and optional object `info`.
  Paths match `^/[A-Za-z0-9_./{}~-]*$`. Path items allow the eight lowercase
  OpenAPI methods and optional array `parameters`. Operations require
  `responses` and allow array `parameters`, object `requestBody` and string
  `operationId` up to 128 characters.
- Response keys match `^[1-5][0-9]{2}$`. Inline responses allow `description`,
  `headers`, `content` and `links`. Header names match
  `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$` and must be unique after folding
  within each response. The helper validates and then ignores `Content-Type`.
- Headers require an inline schema. Omitted `style` defaults to `simple` and
  omitted `explode` to `false`. Only simple serialization with unchanged
  effective `explode` is compared. Boolean header flags, descriptions and
  examples do not affect the set comparison.
- Arrays explicitly declare `type: array` and a single inline `items` schema
  with `type: string`. An enum, when present, must contain one or more unique
  strings. Only `description`, `example` and `examples` annotations may also
  appear on these schemas. Scalar siblings with string, integer, number or
  boolean types are ignored. Scalar type changes and response body arrays
  have [separate header](response-header-schema-change.md) and
  [body](openapi-response-array-enums.md) comparators.

A `complete` result covers this subset only. Unsupported declarations on
either side yield a single `inconclusive` diagnostic and suppress all
findings. These include duplicate folded names, references in compared
structures, default or range statuses, header content serialization, changes
between scalar and array, tuples, composition and additional array or item
constraints. The helper does not interpret request data, response bodies,
links or example contents.

## Limits and integration

Each decoded JSON graph is bounded to 20,000 visited values, depth 16,
1,000 keys per object or entries per dense array and 512 UTF-16 units per
string or key, including ignored fields. Non-JSON, cyclic and oversized
inputs throw `invalid or oversized input`. Callers must supply complete plain
JSON data, detect duplicate keys during decoding and verify revision identity
and provenance.

This helper does not validate full OpenAPI conformance, resolve references,
perform network requests or run Spectral or OpenAPI diff. Issue #509 still
requires separate Tier 0 sandbox integration and verification. Package
exports, manifests, CI and UI are unchanged.
