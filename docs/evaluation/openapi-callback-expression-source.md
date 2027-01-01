# OpenAPI callback expression source comparator

This internal, offline comparator checks whether an unchanged OpenAPI callback
expression of the form `{$request.body#/…}` loses its declared source property
in a retained operation's inline `application/json` request body.

## Scope and behavior

- Module: `packages/evidence/src/openapi-callback-expression-source.ts`
  (internal, not re-exported from `packages/evidence/src/index.ts`).
- Tests: `packages/evidence/test/openapi-callback-expression-source.test.ts`.
- Matches base and head entries by normalized `(path, method, callback, expression)`.
- Unescapes RFC 6901 JSON Pointer tokens (`~1` to `/`, then `~0` to `~`) through
  nested inline object schemas without evaluating callback URLs or invoking
  callback operations.
- Distinguishes a deleted source property (`callback-expression-source-deleted`)
  from a newly optional source property (`callback-expression-source-optional`),
  including when an ancestor object becomes optional while the leaf remains
  required.
- Restricts definite diagnostics to paths that previously resolved in the base
  inline `application/json` schema and emits deterministic `static_tool`
  locations sorted by `(path, method, callback, expression, pointer, code)`.
- Ignores unrelated request body media types (such as `text/plain` or
  `multipart/form-data`) while enforcing input bounds across the full document.
- Returns `status: 'inconclusive'` with `{ code: 'inconclusive' }` for malformed
  JSON Pointers, external or local `$ref` references in supported positions, and
  composed schemas (`allOf`, `oneOf`, `anyOf`, `not`).

## Limits

This comparator is a standalone offline helper. It does not integrate into the
Tier 0 sandbox runner, resolve `$ref` targets, evaluate composed schemas, or
change evidence policy.
