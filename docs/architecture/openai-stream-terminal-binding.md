# OpenAI stream terminal binding evidence

`packages/provider-runtime/test/openai-stream-terminal-binding.test.ts` exercises
`OpenAIProviderAdapter.stream()` and the underlying `streamState` lifecycle checks
through the owned loopback HTTP harness pattern from
`packages/provider-runtime/test/openai.test.ts`. Production behavior is unchanged
and the adapter remains disabled by default under
[ADR 0012](../adr/0012-provider-source-activation-boundary.md).

Refs #320; `CTR-REQ-046`.

## Harness and delivery modes

The test binds an ephemeral `127.0.0.1` HTTP server and stubs `globalThis.fetch`
to reject outbound calls. Only `POST` requests to the fixed
`https://api.openai.com/v1/responses` URL with `redirect: 'error'` and
`accept: 'text/event-stream'` are forwarded to the owned loopback server. All
credentials and model names are synthetic.

Every case runs under both delivery modes and compares their observable outcomes:

- **Single-buffer delivery**: writes the entire CRLF-delimited SSE payload in a
  single `res.end()` call.
- **Split-frame delivery**: writes each SSE frame separately with an event-loop
  turn (`setImmediate`) between frames before closing the response.

For every run, the harness asserts that `authorize` and `fetch` are each called
once, the `authorize` signal is aborted after iteration ends or throws, and the
server response emits `close`.

## Covered cases

- **Complete control**: standard 9-frame sequence yields one `text_delta`
  (`'ok'`) and one terminal `completed` event with `finishReason: 'stop'` and
  `usage: { inputTokens: 2, outputTokens: 3 }`.
- **Token-limited control**: matching `incomplete` item and `response.incomplete`
  frame with `incomplete_details.reason: 'max_output_tokens'` yields one
  `text_delta` (`'ok'`) and one terminal `completed` event with
  `finishReason: 'length'` and `usage: { inputTokens: 2, outputTokens: 3 }`.
- **Response identity changed at completion**: mutating `response.id` in
  `response.completed` surfaces `ProviderError` (`provider: 'openai'`,
  `kind: 'output_invalid'`), emits no `completed` event, omits the synthetic
  key and mutated ID from the serialized error, and releases transport resources.
- **Item identity changed at item completion**: mutating `item.id` in
  `response.output_item.done` surfaces `output_invalid`, emits no `completed`
  event, omits the synthetic key and mutated ID, and releases transport
  resources.
- **Content index changed during delta**: mutating `content_index` from `0` to
  `1` in `response.output_text.delta` surfaces `output_invalid` before emitting
  any `text_delta` or `completed` event and releases transport resources.
- **Final item text changed after valid prefix**: keeping the delta,
  `output_text.done`, `content_part.done`, and `output_item.done` frames valid
  while altering `response.output[0].content[0].text` in `response.completed`
  surfaces `output_invalid`, emits no `completed` event, omits the synthetic key
  and tampered text, and releases transport resources.
- **Skipped sequence number**: jumping from sequence `3` to `5` before
  `response.output_text.delta` surfaces `output_invalid` before emitting any
  `text_delta` or `completed` event and releases transport resources.
- **Repeated sequence number**: repeating sequence `4` on
  `response.output_text.done` surfaces `output_invalid`, emits no `completed`
  event, and releases transport resources.

## Offline replay command

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/openai-stream-terminal-binding.test.ts --maxWorkers=1
```

## Evidence limits

Under [ADR 0012](../adr/0012-provider-source-activation-boundary.md), this suite
is offline protocol evidence with synthetic traffic and unattested transport
provenance. It does not activate the OpenAI adapter, call a live provider,
establish commercial credential or terms eligibility, verify retention or
production performance, record persisted registry conformance results, or cover
tool calls (which remain unsupported by the current text port).
