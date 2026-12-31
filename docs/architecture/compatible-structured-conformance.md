# Compatible adapter structured-output conformance

`packages/provider-runtime/test/compatible-structured-conformance.test.ts`
exercises the internal `CompatibleInvokeAdapter` with injected synthetic byte
exchanges. It follows the nested verdict fixture pattern in
[`structured-adapter-matrix.md`](structured-adapter-matrix.md) and does not
create a URL, credential, registry record, or live capability claim.

## Synthetic profile matrix

The same request and nested Zod verdict schema run under two explicit profiles.
The synthetic family is selected by each test case (`vllm`, `ollama`, or
`sglang`); family names do not add implicit behavior:

| Profile   | Structured JSON mode | Output token field      | Request model             | Expected response identity |
| --------- | -------------------- | ----------------------- | ------------------------- | -------------------------- |
| Profile A | `json_object`        | `max_tokens`            | `synthetic-request-model` | `synthetic-response-alias` |
| Profile B | `json_schema`        | `max_completion_tokens` | `synthetic-request-model` | `synthetic-response-alias` |

The fixtures cover valid nested output, malformed JSON, a wrong nested boolean
type, and a refusal. Each valid profile invocation verifies the encoded request
model and token field, while the response carries the explicitly declared alias.
Both profiles must return equal normalized output, text, finish reason, usage,
and request model for equivalent valid bytes.

Each invalid fixture is exchanged exactly once per profile. Malformed JSON and
schema-invalid nested output reject as `output_invalid`; a refusal rejects as
`content_filtered`. Errors have fixed public messages and do not expose
producer-controlled refusal or output text. No invalid case yields a successful
verdict or causes an automatic retry.

## Verification boundary

This is offline adapter and codec evidence under [ADR 0012](../adr/0012-provider-source-activation-boundary.md).
The injected exchange returns owned bytes and makes no network call. The test
does not establish behavior of any compatible endpoint, live provider
conformance, production registry qualification, activation eligibility, or
vendor capability. Those remain separate evidence and activation decisions.

Run the focused suite with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/compatible-structured-conformance.test.ts --maxWorkers=1
```
