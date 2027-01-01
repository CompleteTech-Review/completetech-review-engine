# Native stream byte ceiling conformance

`packages/provider-runtime/test/native-stream-byte-ceilings.test.ts` exercises
the existing OpenAI and Anthropic native SSE response shapes through fake fetch.
It checks the transport's event and cumulative response byte limits without
contacting providers or changing either limit.

## How the byte counts are established

Fixtures serialize each `event:` line, JSON `data:` line and delimiter as UTF-8
with CRLF, matching the framing used by the native fragmentation suite. The
transport counts the complete event framing, including its terminating blank
line, and counts every received response byte, including SSE comments and all
line endings. A comment containing repeated three-byte `界` characters plus up
to two ASCII bytes is inserted before the event delimiter. This makes the
serialized event exactly 262,144 bytes or 262,145 bytes while keeping its data
valid and unchanged. The comment also ensures that the count is based on encoded
UTF-8 bytes rather than JavaScript character length.

For the cumulative boundary, valid provider frames are padded to sum to exactly
2,097,152 response bytes. The over-limit fixture has nine legal frames of
235,929 bytes each (90% of the event ceiling rounded down), totaling 2,123,361
bytes. For Anthropic, the text is split across four valid delta events; OpenAI's
native shape already has nine frames. Each frame remains below the event limit.
Fixtures stay around 2.1 MiB per case and use bounded in-memory streams.

The exact event case is delivered with chunk boundaries inside a multibyte
comment character and between CR and LF; the cumulative exact and over-limit
cases are delivered whole. Failure assertions cover `output_invalid`, no
successful terminal event, operation abort, reader cancellation, sanitized
errors and a fresh successful stream after an event-limit failure.

## Run offline

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/native-stream-byte-ceilings.test.ts --maxWorkers=1
```

These fixtures establish local byte-count behavior only. They do not record live
provider conformance or alter provider limits.
