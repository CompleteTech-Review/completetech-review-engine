# Offline OpenAPI response property types

`compareOpenApiResponseTypes` compares caller decoded OpenAPI documents and reports changes to primitive types on retained properties in inline `application/json` response objects. It is an internal, bounded static comparator; `complete` covers only this subset and does not establish API compatibility. `inconclusive` returns one fixed diagnostic when either document contains an unsupported or ambiguous relevant shape. Invalid, cyclic, non-JSON or oversized input throws `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, a plain `paths` object, ASCII path keys and the eight lowercase HTTP method keys. Operations have optional string `operationId` and a plain `responses` object. Responses use explicit three digit status codes and inline response objects. For `application/json` (case insensitive), the media object has an inline object schema with a plain `properties` object. Each property schema must have one explicit primitive type: `string`, `integer`, `number` or `boolean`. References, composition, missing types and other property types are inconclusive. Duplicate media keys differing only by case are ambiguous.

## Comparison semantics

Operations match by exact path and method, responses by exact status and properties by exact name. A retained property with a changed type produces `changed-response-property-type`, including path, method, status, property, both types and `static_tool` evidence. Added or removed properties, removed statuses and operations, requiredness changes, enum changes and media changes do not produce diagnostics here. Properties, statuses and locations are emitted in deterministic code unit order. No network resolution or API call is made, and inputs are not mutated.

Both entire decoded documents are bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per string or key. Callers remain responsible for supplying complete trusted documents, detecting duplicate JSON keys discarded during parsing and associating documents with the correct revisions. This helper does not resolve references or claim broad compatibility.
