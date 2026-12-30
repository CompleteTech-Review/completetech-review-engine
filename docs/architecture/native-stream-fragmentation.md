# Native stream fragmentation conformance

`packages/provider-runtime/test/native-stream-fragmentation.test.ts` exercises
both native streaming adapters (`AnthropicProviderAdapter` and
`OpenAIProviderAdapter`) through the same offline SSE transport-fragmentation
conformance cases. Production behavior is unchanged.

Refs #320; `CTR-REQ-046`.

## Shared protocol fixture and transport seam

Whereas `structured-adapter-matrix.test.ts` checks `invoke` with structured
output validation, this suite checks `stream` over the existing
`fetch`/`ReadableStream` transport seam using deterministic byte chunks and
synthetic credentials only. `globalThis.fetch` is stubbed to reject outbound
calls and only serves `POST` requests with `redirect: 'error'` and
`accept: 'text/event-stream'` to the fixed Anthropic and OpenAI URLs.

Both adapters receive equivalent native SSE event streams serialized with CRLF
separators representing:

- Three text deltas containing ASCII and multibyte UTF-8 characters (`café `,
  `中文 `, `🧪 ok`), reconstructing to `café 中文 🧪 ok`.
- Exact usage `{ inputTokens: 17, outputTokens: 29 }`.
- Terminal finish reason `stop`.

## Deterministic chunking and failure cases

For each adapter, every successful fragmentation plan is asserted to match its
unsplit single-chunk control on reconstructed text, single terminal `completed`
event (as the last event), `finishReason`, exact `usage`, and single
`authorize`/`fetch` counts:

- **Single-byte splits**: every byte delivered in its own chunk (splitting
  multibyte UTF-8, CRLF separators, and event boundaries).
- **Targeted multibyte UTF-8 and CRLF splits**: splits inside `é` (2-byte),
  `中` (3-byte), and `🧪` (4-byte), and between every `\r` and `\n`.
- **Event boundary splits**: cuts between event header/data lines and trailing
  CRLF delimiters.
- **Coalesced multi-frame chunks**: multiple complete SSE frames packed into
  single chunks.
- **Mixed split prefix and coalesced tail**: split multibyte/CRLF prefix
  followed by a coalesced multi-frame tail.

Failure and cleanup cases assert no false `completed` event:

- **EOF before required provider terminal frame**: valid SSE framing omitting
  `message_stop` (Anthropic) or `response.completed` (OpenAI) rejects with
  `ProviderError` (`kind: 'output_invalid'`) and aborts the operation signal.
- **Truncated bytes mid-frame at EOF**: incomplete trailing event rejects with
  `output_invalid` and aborts the operation signal.
- **Interrupted multibyte UTF-8 at EOF**: cut mid-character in `🧪` rejects with
  `output_invalid` and aborts the operation signal.
- **Mid-stream transport interruption**: stream error after the first text delta
  rejects with `ProviderError`, omits the raw transport diagnostic sentinel, and
  aborts the operation signal.
- **Early iterator return**: calling `return(undefined)` after the first
  `text_delta` aborts the `authorize` signal and invokes stream `cancel` once.

## Offline replay command

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/native-stream-fragmentation.test.ts --maxWorkers=1
```

## Evidence limits

- This suite provides offline protocol and transport-framing conformance only,
  using synthetic credentials and native protocol fixtures.
- It does **not** run against live Anthropic, Vertex, or OpenAI endpoints and
  does **not** claim live conformance.
- It does **not** update persisted registry status or capability receipts.
- Tool-call streaming, live error conditions, cache hits, terms eligibility, and
  data retention remain outside this test's scope.
