# Structured output at provider token limits

An owned loopback replay exercises structured invocation through the native
Anthropic and OpenAI adapters. It sends a request with a 64 token output budget
and returns a response whose provider stop metadata marks that budget as
exhausted. Anthropic expresses this as `stop_reason: max_tokens`; OpenAI
expresses it as `status: incomplete` with
`incomplete_details.reason: max_output_tokens`.

The adapters validate structured text even when generation stops for length. A
syntactically complete object matching the requested nested schema is returned
with `finishReason: length` and the provider usage intact. Reaching the limit
does not turn the stop into success: a normal completed response returns
`finishReason: stop`. Truncated JSON and syntactically complete JSON missing a
required nested field reject with the provider-attributed `output_invalid`
error, and neither error contains the raw response marker.

Each replay makes one authorization call and one request. A normal completion
is compared with the token-limited valid response for each provider. This is
offline owned-protocol evidence; token usage and terminal metadata are
synthetic response fields, not a measurement of vendor tokenization or live
provider behavior.

Run the focused test with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-token-limit-replay.test.ts --maxWorkers=1
```

Streaming behavior, registry activation, publication decisions, and live
traffic are outside this replay.
