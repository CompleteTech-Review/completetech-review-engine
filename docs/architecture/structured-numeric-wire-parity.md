# Structured numeric wire parity

`packages/provider-runtime/test/structured-numeric-wire-parity.test.ts` exercises
numeric JSON parsing and schema validation across both native structured-output
invocation paths (`AnthropicProviderAdapter` and `OpenAIProviderAdapter`) using
the offline loopback HTTP transport pattern from
`structured-output-array-parity.test.ts`, and compares every accepted value and
rejected payload against core `parseStructuredOutput`.

Refs #321; `CTR-REQ-046`, `CTR-REQ-049`.

## Shared schema

`numericReportSchema` models a report with numeric fields at both the summary
and nested finding levels, using only constructs supported by both native
adapters (draft-7 JSON Schema, OpenAI strict mode with every property required)
and the core `compileStructuredSchema` subset:

- Root `z.object` with `reportId: z.string()`, `summary` (`totalFindings: z.number()`,
  `aggregateDelta: z.number()`), and `findings` (`z.array` of objects).
- Each element of `findings` carries `id: z.string()`, `line: z.number()`,
  `score: z.number()`, `delta: z.number()`, and `notes: z.string()`.

All properties are required; no optional properties, unions, refinements, or
transforms are used.

## Literal wire fixtures

Every fixture supplies literal response text directly (without `JSON.stringify`)
so exact numeric syntax reaches `JSON.parse` and the adapters unchanged.

### Valid fixtures

- `valid-finite-fractions-and-negatives`: finite decimals (`0.25`, `12.75`),
  negative values (`-0.5`, `-12.25`, `-100`), and zero (`0`).
- `valid-exponent-notation`: lowercase and uppercase exponents with unsigned,
  positive, and negative signs (`1e2`, `2.5E-3`, `1.5e-6`, `2E+1`, `0e0`,
  `-4.2e+1`, `3e0`, `9.5e1`, `2.5e0`, `-3.95e1`).
- `valid-mixed-numeric-forms`: integers, fractions, negative exponents, and
  unit exponents combined across summary and finding records.

### Invalid fixtures

Each invalid fixture keeps the first two findings valid and introduces a single
invalid nested numeric value in the third finding, with unique sentinel strings
on both the valid head and the offending tail plus forbidden numeric fragments:

- `quoted-nested-number`: `"score":"0.75"`.
- `null-nested-number`: `"line":null`.
- `malformed-leading-zero-number`: `"line":01`.
- `malformed-trailing-decimal-number`: `"score":1.`.
- `malformed-leading-plus-number`: `"delta":+1.5`.
- `malformed-bare-decimal-number`: `"score":.5`.
- `malformed-exponent-missing-digits`: `"delta":1e`.
- `non-json-nan-token`: `"score":NaN`.
- `non-json-infinity-token`: `"score":Infinity`.
- `exponent-overflow-positive-infinity`: `"score":1e309` (syntactically valid
  JSON exponent that overflows IEEE-754 double precision to `Infinity`).
- `exponent-overflow-negative-infinity`: `"delta":-1e309` (syntactically valid
  JSON exponent that overflows IEEE-754 double precision to `-Infinity`).

## What the test establishes

1. **Request schema parity.** Both adapters send the exact same draft-7 JSON
   Schema derived from `numericReportSchema` (`output_config.format.schema` for
   Anthropic and `text.format.schema` for OpenAI).
2. **Core parser parity.** For every valid fixture, both adapters return the
   same decoded value as `parseStructuredOutput`. For every invalid fixture,
   core and both adapters reject with `ProviderError` (`kind: 'output_invalid'`,
   `retryable: false`, `statusCode: undefined`) and the exact sanitized message
   `${provider} call failed: output_invalid`.
3. **Whole-batch rejection and no leakage.** A single invalid nested numeric
   field rejects the entire batch with no partially usable output. Neither the
   raw response text, the head or tail sentinels, nor the offending numeric
   fragments appear in the public error surface.
4. **Single invocation per fixture.** Each wire fixture records `fetchCalls: 1`,
   `serverRequests: 1`, and `authorizeCalls: 1` per provider with no retry or
   repair call.

## Limits of the number schema

In `packages/core/src/provider.ts`, `compileStructuredSchema` permits only
unconstrained `z.number()` declarations whose internal `checks` array is absent
or empty:

- **Finite IEEE-754 numbers only.** `JSON.parse` decodes syntactically valid
  JSON numbers to IEEE-754 double-precision numbers. Overflows such as `1e309`
  and `-1e309` become `Infinity` and `-Infinity`, which Zod v4 `z.number()`
  rejects as `output_invalid`.
- **No integer or range checks in the compiled subset.** Declaring
  `z.number().int()`, `.min(...)`, `.max(...)`, `.positive()`, `.nonnegative()`,
  `.multipleOf(...)`, or other Zod checks populates `def.checks` and is rejected
  by `compileStructuredSchema` with `ProviderError` (`kind: 'invalid_request'`)
  before any transport call or authorization hook runs. The test verifies this
  for `z.number().int()` and `z.number().min(0)` with zero transport calls.
- **No semantic range enforcement on `line`, `score`, or `delta`.** Because
  schema-level checks are outside the compiled subset, callers that require
  integer line numbers, bounded scores, or non-negative counts must enforce
  those domain invariants after structured parsing.
- **JavaScript number precision.** Very large integers or high-precision decimal
  fractions are rounded to IEEE-754 double precision by `JSON.parse`.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-numeric-wire-parity.test.ts --maxWorkers=1
```

## Offline boundary and scope

This change is test- and documentation-only and leaves runtime behavior
unchanged. All traffic stays on local `127.0.0.1` loopback servers with
`globalThis.fetch` stubbed to forbid outbound calls and enforce the fixed
Anthropic and OpenAI request URLs, `method: 'POST'`, and `redirect: 'error'`.

Out of scope:

- Raw (non-structured) responses.
- Streaming output policy and streaming schemas.
- Provider settings or retry/repair policy changes.
- Live vendor calls, credentials, or cloud endpoints.
