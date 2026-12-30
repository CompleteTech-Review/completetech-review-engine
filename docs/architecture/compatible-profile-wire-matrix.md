# Compatible invoke adapter wire profile matrix (partial #333)

<!-- ctr-key: CTR-E06-F09-T01 -->

`packages/provider-runtime/test/compatible-profile-wire-matrix.test.ts` runs an
offline conformance matrix across the declared wire profiles accepted by
`defineOpenAICompatibleProfile` and executed through `CompatibleInvokeAdapter`
using an in-memory recording byte exchange.

## Matrix dimensions

The matrix crosses every accepted declaration axis (5 × 2 × 3 = 30 synthetic
profiles):

- **Family labels:** `vllm`, `sglang`, `ollama`, `llama.cpp`, `openrouter`
- **Output token field:** `max_tokens`, `max_completion_tokens`
- **Structured output mode:** `none`, `json_object`, `json_schema`

Each profile declares a unique synthetic `responseModel` alias explicitly. No
family label supplies implicit wire defaults, model aliases, token limits, or
capability flags.

## Checks per profile

1. **Plain text operation (all 30 profiles):** Invokes without
   `structuredOutput` and verifies that the recording exchange receives the
   exact declared token field, omits its alternative, sets `stream: false` and
   `n: 1`, omits `response_format`, and returns the normalized
   `ProviderResponse` with `output: undefined`.
2. **Structured output encoding:**
   - For `json_object` profiles, verifies `response_format` equals
     `{ type: 'json_object' }` and the decoded response matches the Zod schema.
   - For `json_schema` profiles, verifies `response_format` equals
     `{ type: 'json_schema', json_schema: { name: 'review_verdict', strict: false, schema } }`
     with the compiled draft-7 schema and the decoded response matches the Zod
     schema.
3. **Rejection before exchange:**
   - For `none` profiles, structured requests fail with
     `ProviderError({ provider: 'openai-compatible', kind: 'invalid_request' })`
     with zero recorded exchange calls.
   - For all 30 profiles, `stream(...)` fails with `invalid_request` with zero
     recorded exchange calls.
4. **Negative controls (all 30 profiles):**
   - Returning a neighboring profile's declared `responseModel` alias fails with
     `output_invalid` after a single exchange call, omitting both the response
     sentinel content and the neighboring alias from error message, serialized
     fields, and stack.
   - Returning `completion_tokens` equal to `maxOutputTokens + 1` fails with
     `output_invalid` after a single exchange call, omitting the response
     sentinel content from error message, serialized fields, and stack.

## Scope and limitations

These tests are **synthetic permutations of source declarations** against an
in-memory recording exchange. They verify local encoding, pre-exchange
rejection, and response validation rules only. They perform no network access,
introduce no vendor defaults, add no streaming support, and make no activation
or registry changes.

Under [ADR 0012](../adr/0012-provider-source-activation-boundary.md), passing
this matrix establishes **no real endpoint capabilities**, model availability,
server-version compatibility, terms eligibility, retention approval, or live
conformance for #333 or its prerequisites.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/compatible-profile-wire-matrix.test.ts --maxWorkers=1
```
