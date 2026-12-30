# Structured-output adapter matrix

`packages/provider-runtime/test/structured-adapter-matrix.test.ts` runs one
shared structured-response fixture matrix against the native
`AnthropicProviderAdapter` and `OpenAIProviderAdapter` `invoke` paths using
test-only loopback HTTP transports.

Refs #321; `CTR-REQ-046`, `CTR-REQ-049`.

## Shared schema and fixture matrix

Both adapters receive the same nested Zod schema (`decision`, `summary` with
nested `metadata`, and `checks` array items) and the same 14 response fixtures:

- **Valid output** (`valid-nested-output`): matches every nested object, enum,
  scalar, and array element constraint.
- **Wrong nested types** (`wrong-nested-scalar-type`,
  `wrong-deeply-nested-boolean-type`, `wrong-nested-array-item-type`): string
  values where numbers or booleans are required inside nested objects and array
  elements.
- **Missing mandatory keys** (`missing-top-level-mandatory-key`,
  `missing-nested-mandatory-key`, `missing-array-item-mandatory-key`): omitted
  required fields at the root, nested `metadata`, and `checks` item levels.
- **Malformed JSON** (`malformed-truncated-json`, `malformed-trailing-text`):
  truncated JSON and valid JSON followed by trailing non-JSON text.
- **Schema-incompatible yet well-formed responses**
  (`incompatible-well-formed-object`, `incompatible-well-formed-array`,
  `incompatible-nested-enum-value`, `incompatible-well-formed-primitive`,
  `incompatible-well-formed-null`): syntactically valid JSON that fails the
  requested schema.

Invalid fixtures carry unique sentinel strings where the response holds text so
the test can verify that public error surfaces do not echo raw model output.

## What the test proves

1. **Request schema parity.** Both adapters serialize and send the same draft-7
   JSON Schema derived from `reviewVerdictSchema` (`output_config.format.schema`
   for Anthropic and `text.format.schema` for OpenAI).
2. **Normalized outcome parity.** For the valid fixture, both adapters return
   identical `output`, `text`, `finishReason`, and `usage`. For every invalid
   fixture, both adapters reject with `ProviderError` (`kind: 'output_invalid'`,
   no `statusCode`) and yield no usable output.
3. **No raw content leakage.** Public error text and enumerable fields never
   contain the raw response text or the fixture sentinel.
4. **No repeated invocation.** Each fixture records exact fake transport counts
   of `fetchCalls: 1`, `serverRequests: 1`, and `authorizeCalls: 1` per
   provider. Across the full 14-fixture matrix, each provider makes exactly 14
   calls with no automatic retry or repair invocation.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-adapter-matrix.test.ts --maxWorkers=1
```

## Offline boundary and scope

This change is test-only and runs completely offline against local `127.0.0.1`
HTTP servers; `globalThis.fetch` is stubbed to reject outbound calls and only
permits the fixed Anthropic and OpenAI request URLs with `method: 'POST'` and
`redirect: 'error'`.

Out of scope for this matrix:

- Raw plain-text invocations and streaming semantics (no universal schema
  contract yet; tracked in #321).
- Live provider endpoints, credentials, terms approval, and cloud/Vertex
  conformance.
- Production registry qualification and activation.
- Any new retry or structured-output repair policy.
