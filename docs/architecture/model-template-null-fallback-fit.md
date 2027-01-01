# Model output to prompt template null fallback fit

`compareModelTemplateNullFallbackFit` extends the internal binding check in `model-template-output-binding.ts` to distinguish a present `null` value on a required object path from a missing path. It compares decoded before and after schemas with explicit template bindings that declare:

- `templateId` and `input` (unique pair per snapshot; duplicate identities are rejected),
- `path` as an array of property-name segments (so literal dotted keys such as `account.info` and `display.name` remain unambiguous),
- `acceptsNull` indicating whether the template input accepts a present `null` directly, and
- `fallback` declared as `'none'`, `'missing_only'`, or `'missing_and_null'`.

The helper does not render prompts, call models, or infer engine-specific default semantics. A `'missing_only'` default is treated as applying only to missing paths and therefore does not absorb a present `null` value; only `'missing_and_null'` absorbs both.

## Supported schema subset

- Nested object schemas with `type: 'object'`, `properties`, and optional `required` arrays.
- Scalar leaf schemas: `type: 'string' | 'number' | 'integer' | 'boolean'`.
- Explicitly nullable leaf schemas: `type: 'null'` or a two-element type array pairing one scalar leaf type with `'null'` (in either order, e.g. `['string', 'null']`).
- Local single-name references through root-level `$defs` or `definitions`.

Composition keywords (`anyOf`, `oneOf`, `allOf`), OpenAPI `nullable: true`, arrays, multi-scalar unions, nullable objects, extra keywords, nested definition blocks, unresolved or cyclic references, missing properties, and bindings targeting object nodes rather than leaves are unsupported and return one fixed `inconclusive` result.

## Input and output limits

Following `model-template-output-binding.ts`, inputs must be plain decoded data (no cycles, getters, symbols, or non-enumerable properties) with exact keys on snapshots and bindings:

- `MAX_NODES = 20_000`
- `MAX_DEPTH = 12`
- `MAX_WIDTH = 1_000`
- `MAX_BINDINGS = 2_000`
- `MAX_DIAGNOSTICS = 2_000`
- `MAX_STRING_LENGTH = 512`
- Identifier and segment pattern: `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`

Exceeding any limit or failing validation returns `{ status: 'inconclusive', evidenceLevel: 'model_inferred', diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }] }`.

## Semantics and evidence level

For matching `(templateId, input)` bindings with unchanged `path`, a diagnostic (`unhandled-null-reachable`) is emitted only when the binding was not already exposed in `before` and becomes exposed in `after`:

1. Every segment along `path` is in its parent object's `required` list.
2. The resolved leaf schema is explicitly nullable.
3. `acceptsNull` is `false`.
4. `fallback` is `'none'` or `'missing_only'`.

Diagnostics are sorted deterministically by `templateId`, `input`, and `leafSegment`. Shared paths across templates are evaluated independently per `(templateId, input)`. Results are capped at `model_inferred` and make no runtime claims. The helper remains internal to `@ctr/evidence` and is not exported from `packages/evidence/src/index.ts`.
