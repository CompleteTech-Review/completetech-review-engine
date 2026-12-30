# Offline OpenAPI request integer multiple delta

`compareOpenApiRequestMultiples` is an internal, bounded comparator for retained inline integer properties in OpenAPI 3.1 JSON request bodies. A `complete` result covers only this subset and is not a compatibility verdict. Unsupported or malformed comparisons return one fixed `inconclusive` diagnostic.

## Supported subset and semantics

Documents use OpenAPI `3.1.x`, exact path and lowercase HTTP method operation matching, and inline `application/json` object request schemas, following [request numeric limits](openapi-request-number-limits.md). The comparator considers only properties retained with `type: integer` on both sides. Other primitive property types and property additions or removals are skipped.

An otherwise unconstrained integer may omit `multipleOf` or specify a positive safe integer. Omission means divisor one. With old divisor `d1` and new divisor `d2`, the change excludes formerly valid integers when `d1 % d2 !== 0`. A diagnostic includes the old divisor as a positive witness, along with the path, method, property, both divisors, and `static_tool` evidence. Removing or relaxing a divisor does not produce a finding. Diagnostics are ordered by path, method, and property, regardless of input key order.

Bounds, enum or const constraints, references, compositions, non-integer or invalid divisors, and unsupported schema shapes make the entire comparison inconclusive, because these can alter or obscure the set of valid integer values. Duplicate operation IDs are rejected as ambiguous. Duplicate JSON object keys that were discarded by the caller's decoder cannot be detected.

## Limits and evidence

Both caller-decoded values are bounded to 20,000 visited values, depth 12, 1,000 keys or array entries, and 512 UTF-16 units per string or key. More than 1,000 findings produces an inconclusive result. Inputs are not mutated. This helper does not resolve references, fetch schemas, establish runtime behavior, or claim test, CI, drill, or load-test evidence. Its evidence ceiling is `static_tool`; it remains internal to `@ctr/evidence` and does not change public exports or live integrations.

Focused test command: `pnpm --filter @ctr/evidence exec vitest run test/openapi-request-multiples.test.ts`.
