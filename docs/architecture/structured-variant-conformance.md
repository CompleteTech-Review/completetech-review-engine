# Structured discriminated-variant conformance

`packages/provider-runtime/test/structured-variant-conformance.test.ts` tests a
draft-7 representable Zod discriminated union with strict branches using the
local loopback harness pattern from
[`structured-adapter-matrix.md`](structured-adapter-matrix.md).

Refs #321; `CTR-REQ-046`, `CTR-REQ-049`.

## Schema and fixture matrix

`discriminatedReviewResultSchema` is a `z.discriminatedUnion('status', [...])`
with two `z.strictObject` branches:

- `accepted`: `status: 'accepted'`, `summary`, and non-negative integer
  `checkedFiles`.
- `changes_required`: `status: 'changes_required'`, `summary`, and non-empty
  `findings` array whose items are strict objects with `id`, `file`, positive
  integer `line`, `severity` enum (`low` | `medium` | `high`), and `message`.

The 14 owned fixtures cover:

- **Valid variants** (`valid-accepted`, `valid-changes-required`): each branch
  returns its typed discriminated value.
- **Unknown discriminator tag** (`unknown-discriminator-tag`): unsupported
  `status` value.
- **Cross-branch fields** (`accepted-with-findings-field`,
  `changes-required-with-checked-files-field`): valid branch payload augmented
  with a field belonging exclusively to the other branch.
- **Extra strict fields** (`accepted-with-unknown-extra-field`,
  `finding-with-unknown-extra-field`): undeclared fields on a branch object or
  nested finding item.
- **Incomplete nested findings** (`changes-required-empty-findings`,
  `changes-required-finding-missing-line`,
  `changes-required-finding-missing-severity`,
  `changes-required-finding-invalid-line`): empty list, omitted required keys,
  and non-positive line number.
- **Mixed variants** (`mixed-accepted-with-only-findings`,
  `mixed-changes-required-with-only-checked-files`): one branch's tag paired
  with the other branch's payload field.
- **Missing discriminator tag** (`missing-discriminator-tag`): omitted `status`
  carrying fields from both branches.

Invalid fixtures carry unique sentinel strings to verify diagnostics never echo
raw fixture text.

## Current native adapter boundary (observed gap)

While `z.toJSONSchema(discriminatedReviewResultSchema, { target: 'draft-7', io: 'output', cycles: 'throw', unrepresentable: 'throw' })`
produces a valid draft-7 JSON Schema with `oneOf` and
`additionalProperties: false` on both branches and nested findings (`minItems: 1`),
the current native adapters **cannot yet accept this schema**:

1. **`@ctr/core` (`compileStructuredSchema` in `packages/core/src/provider.ts`)**
   only allows `string`, `number`, `boolean`, `null`, `literal`, `enum`,
   `array`, `object`, `optional`, `nullable`, and `nonoptional` — with no
   `checks` (rejecting `.min()`, `.int()`, `.positive()`, `.nonnegative()`), no
   `catchall` (rejecting `z.strictObject`), and no `union`/`discriminatedUnion`.
2. **`OpenAIProviderAdapter.prepare()` (`packages/provider-runtime/src/openai.ts`)**
   additionally requires `schema['type'] === 'object'` at the root (rejecting
   the top-level `oneOf` emitted for `z.discriminatedUnion`) and traverses
   `properties`, `items`, and `anyOf`, not `oneOf`.

Because of these existing guards, both `AnthropicProviderAdapter.invoke()` and
`OpenAIProviderAdapter.invoke()` fail closed with a sanitized
`ProviderError` (`kind: 'invalid_request'`, no `statusCode`), zero transport
calls (`fetchCalls: 0`, `serverRequests: 0`, `authorizeCalls: 0`), and no raw
fixture text or sentinel leakage.

## What the test proves

1. **Draft-7 schema emission.** `z.toJSONSchema` emits draft-7 `oneOf` with no
   root `type`, `additionalProperties: false` on both branches, `minItems: 1`
   on `findings`, and `additionalProperties: false` on nested finding items.
2. **Variant contract verification.** Parsing the 14 fixtures directly against
   `discriminatedReviewResultSchema` accepts both valid typed variants and
   rejects all 12 invalid cases.
3. **Fail-closed native adapter boundary.** Both native adapters reject the
   unsupported discriminated-union request with sanitized `invalid_request`
   errors before `authorize` or `fetch` runs, making zero outbound requests and
   leaking no fixture text.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-variant-conformance.test.ts --maxWorkers=1
```

## Offline boundary and scope

This addition is test- and documentation-only and runs completely offline
against local `127.0.0.1` HTTP servers with stubbed `globalThis.fetch`. No
provider source files, schema generation policies, raw text policies, streaming
policies, credentials, or external requests were changed or used.

Supporting discriminated-union structured outputs end to end across
`AnthropicProviderAdapter` and `OpenAIProviderAdapter` requires owner review
and separate source changes to `compileStructuredSchema` and OpenAI's schema
envelope/validator.
