# Structured-output array parity

`packages/provider-runtime/test/structured-output-array-parity.test.ts` exercises
a shared, nested array structured-output schema through both native adapters
(`AnthropicProviderAdapter` and `OpenAIProviderAdapter`) using offline
loopback HTTP transports patterned after `structured-adapter-matrix.test.ts`,
and compares every accepted value and rejected payload against core
`parseStructuredOutput`.

Refs #321; `CTR-REQ-046`, `CTR-REQ-049`.

## Shared schema

`reviewBatchSchema` uses only constructs supported by both native adapters
(draft-7 JSON Schema, OpenAI strict mode with every object property required)
and the core `compileStructuredSchema` subset:

- Root `z.object` with `batchId` (`z.string`), `summary` (`z.object` with
  `totalRecords: z.number()` and `hasBlocking: z.boolean()`), and `findings`
  (`z.array` of nested objects).
- Each element of `findings` carries `id` (`z.string`), `severity` (`z.enum`),
  `location` (`z.object` with `path: z.string()` and `line: z.number()`),
  `verified` (`z.boolean`), `notes` (`z.string().nullable()`), and `tags`
  (`z.array(z.string())`).

No optional properties, unions, refinements, or transforms are used.

## Fixtures

The suite runs 13 fixtures across valid and invalid array cases:

### Valid fixtures

- `valid-empty-array`: empty `findings: []` array with matching summary counts.
- `valid-escaped-unicode-records`: explicit JSON `\uXXXX` escapes (accented
  Latin, CJK, surrogate pair, `\u2028`/`\u2029` line separators, escaped quote
  and backslash) across root, nested object, nullable field, and tag array
  values.
- `valid-nullable-and-nested-tags`: multiple valid records mixing `null` and
  string values in the nullable `notes` field alongside empty and populated
  `tags` arrays.

### Invalid fixtures

- `later-record-wrong-nested-number-type`: first two records valid; third
  record has a string for `location.line`.
- `later-record-missing-required-field`: first two records valid; third record
  omits required `verified`.
- `later-record-invalid-enum`: first two records valid; third record uses an
  undeclared `severity` value.
- `later-record-wrong-nested-tag-element-type`: first two records valid; third
  record mixes a number into `tags`.
- `null-in-required-top-level-field`: `batchId: null` with an otherwise valid
  `findings` array.
- `null-in-required-array-position`: `findings: null` instead of an array.
- `null-in-required-later-record-field`: first record valid; second record has
  `id: null`.
- `null-in-required-nested-location-object`: first record valid; second record
  has `location: null`.
- `malformed-final-record-after-many-valid`: 25 valid records followed by a
  truncated final JSON record.
- `schema-invalid-final-record-after-many-valid`: 25 valid records followed by
  a syntactically valid final record with `verified: 'false'`.

Invalid fixtures attach unique sentinel strings to both valid leading records
and offending trailing records.

## What the test establishes

1. **Request schema parity.** Both adapters send the exact same draft-7 JSON
   Schema derived from `reviewBatchSchema` (`output_config.format.schema` for
   Anthropic and `text.format.schema` for OpenAI).
2. **Core parser parity.** For every valid fixture, both adapters return the
   same decoded value as `parseStructuredOutput`. For every invalid fixture,
   core and both adapters reject with `ProviderError` (`kind: 'output_invalid'`,
   no `statusCode`).
3. **No partial output or leakage.** When an earlier record is valid (including
   25 valid leading records before a malformed or invalid tail), the entire
   invocation rejects with no partial output, and neither the raw response text
   nor any leading or trailing sentinel appears in the public error surface.
4. **Single invocation per fixture.** Each fixture records `fetchCalls: 1`,
   `serverRequests: 1`, and `authorizeCalls: 1` per provider with no retry or
   repair call.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-output-array-parity.test.ts --maxWorkers=1
```

## Offline boundary and scope

This change is test- and documentation-only and leaves runtime behavior
unchanged. All traffic stays on local `127.0.0.1` loopback servers with
`globalThis.fetch` stubbed to forbid outbound calls and enforce the fixed
Anthropic and OpenAI request URLs, `method: 'POST'`, and `redirect: 'error'`.

Out of scope:

- Live vendor calls, credentials, or cloud/Vertex endpoints.
- Any new retry or structured-output repair policy.
- Plain-text and streaming output schema contracts (tracked in #321).
