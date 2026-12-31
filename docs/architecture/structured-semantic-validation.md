# Structured-output semantic validation

`packages/provider-runtime/test/structured-semantic-validation.test.ts` extends
the offline conformance coverage in
[`structured-adapter-matrix.md`](structured-adapter-matrix.md) beyond JSON
syntax and shape errors to local cross-field semantic rules.

Refs #321; `CTR-REQ-046`, `CTR-REQ-049`.

## Why this layer is tested separately

`@ctr/core`'s `compileStructuredSchema` intentionally compiles only a bounded
declarative subset of Zod schemas and rejects any schema carrying `checks`
(including `.refine()` callbacks) with `ProviderError` (`kind: 'invalid_request'`)
before admission or network transport. That prevents arbitrary callbacks from
running inside the adapter boundary and avoids silently stripping local rules.

Because cross-field invariants cannot be expressed in the compiled wire subset,
this suite tests both boundaries over owned loopback `127.0.0.1` HTTP servers:

1. **Direct adapter boundary:** passing a refined Zod schema directly as
   `structuredOutput.schema` fails closed with `ProviderError`
   (`kind: 'invalid_request'`, no `statusCode`), without invoking the callback,
   admission hook, or `fetch`.
2. **Representable wire schema + local cross-field refinement:** the native
   `AnthropicProviderAdapter` and `OpenAIProviderAdapter` `invoke` paths receive
   a representable Zod object schema (`wireFindingsReportSchema`), and the
   returned `response.output` is then checked by a local refinement
   (`semanticFindingsReportSchema`) before any output is treated as usable.

## Shared schema and fixtures

The wire schema represents a findings report (`status`, `declaredCount`,
`hasBlocking`, `summary`, and `findings[]`). The local refinement enforces three
cross-field rules that JSON Schema shape checks alone do not catch:

- `declaredCount === findings.length`
- `(status === 'clean') === (findings.length === 0)`
- `hasBlocking === findings.some((finding) => finding.blocking)`

The 11 synthetic fixtures cover:

- **Valid controls** (`valid-empty-clean`, `valid-with-blocking-finding`,
  `valid-non-blocking-finding`): satisfy both the wire shape and all local rules.
- **Semantic-invalid responses** (`count-higher-than-array`,
  `count-lower-than-array`, `count-negative-for-empty`,
  `status-clean-with-findings`, `status-findings-with-empty`,
  `has-blocking-true-without-blocking`, `has-blocking-false-with-blocking`):
  valid JSON satisfying `wireFindingsReportSchema`, but violating one of the
  local cross-field invariants. Each carries a unique sentinel string.
- **Shape-invalid control** (`shape-invalid-count-type`): string `declaredCount`
  rejected inside the adapter itself.

## What the suite proves

1. **Wire schema parity.** Both adapters send the exact draft-7 JSON Schema
   derived from `wireFindingsReportSchema` (`output_config.format.schema` for
   Anthropic, `text.format.schema` for OpenAI).
2. **Semantic violations never return usable output.** Valid JSON that satisfies
   the wire shape but violates a local cross-field rule is rejected with
   `ProviderError` (`kind: 'output_invalid'`, no `statusCode`) across both
   providers.
3. **No response text leakage.** Error strings and enumerable fields do not
   contain raw response text or fixture sentinels.
4. **No hidden retries or stale state.** Each call records exact transport
   counts (`fetchCalls`, `serverRequests`, `authorizeCalls`). A sequence of
   repeated invalid calls (3 semantic-invalid + 1 shape-invalid) followed by a
   valid call on the same adapter instance makes exactly 5 calls, rejects the
   first 4 cleanly, and returns the 5th valid output.
5. **Fail-closed direct refinement rejection.** Passing the refined schema
   directly to either adapter rejects with `invalid_request` and zero admission,
   network, or callback calls.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-semantic-validation.test.ts --maxWorkers=1
```

## Limits of this evidence

- Runs offline against owned loopback `127.0.0.1` HTTP servers with synthetic
  keys and stubbed `globalThis.fetch`; it does not test live vendor endpoints,
  credentials, terms approval, or Vertex/cloud transports.
- ADR 0012 activation defaults and production code are untouched.
- Demonstrates caller-side local refinement layered on top of the existing
  native adapters; it does not add native adapter support for `.refine()`
  callbacks or automatic repair retries.
- Raw plain-text and streaming output contracts remain out of scope (tracked in
  #321).
