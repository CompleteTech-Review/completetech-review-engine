# Structured Unicode wire roundtrip

`packages/provider-runtime/test/structured-unicode-wire-roundtrip.test.ts`
exercises schema-validated Unicode text roundtrips across the native
`AnthropicProviderAdapter` and `OpenAIProviderAdapter` `invoke` paths using the
offline `127.0.0.1` loopback transport pattern from
[`structured-adapter-matrix.md`](structured-adapter-matrix.md).

Refs #321; `CTR-REQ-046`, `CTR-REQ-049`.

## Schema and exact text constraints

Both adapters receive the same nested Zod schema (`unicodeRoundtripSchema`)
compatible with draft-7 JSON Schema, OpenAI strict mode (all object properties
required), and `@ctr/core`'s `compileStructuredSchema` declarative subset:

- `status`: `z.literal('verified')`
- `details.emojiTag`: `z.literal('🎉')` (U+1F389; 4-byte UTF-8 sequence and
  paired surrogate escape `\ud83c\udf89`)
- `details.decomposedLabel`: `z.literal('cafe\u0301')` (NFD decomposed `e` +
  combining acute accent U+0301, length 5)
- `details.multilineNote`: `z.literal('line-one\nline-two\r\nindented:\t"quoted"\\slash')`
  (LF, CRLF, tab, escaped quote, and backslash)
- `details.scripts.greeting`: `z.literal('日本語・العربية・Привет')` (CJK, Arabic,
  and Cyrillic non-Latin property values)
- `details.scripts.scriptCode`: `z.enum(['日本語', 'العربية', 'Привет'])`
- `items`: array of objects with `label: z.string()`, `verified: z.boolean()`,
  and `score: z.number()`

Using `z.literal(...)` keeps the exact text constraints inside the adapter's
declarative schema subset without `.refine()` callbacks.

## Wire encodings and split transport writes

The valid payload is transmitted through both adapters in two distinct wire
representations that decode to the same value:

1. **Literal UTF-8 (`valid-literal-utf8-split-multibyte`)**: raw multibyte
   UTF-8 bytes on the wire, with chunked HTTP writes split inside the 4-byte
   emoji sequence, the 2-byte combining acute accent, the 3-byte CJK character,
   and the 2-byte Arabic character.
2. **JSON `\uXXXX` escapes (`valid-json-escapes-split-sequences`)**: non-ASCII
   code units encoded as explicit `\uXXXX` escapes (including paired surrogate
   escapes `\ud83c\udf89` and combining mark escape `\u0301`), with chunked
   HTTP writes split inside the high surrogate escape, between the paired
   surrogates, inside the low surrogate escape, inside the combining and CJK
   escapes, and between `\r` and `\n`.

## Negative cases

Five invalid fixtures carry unique sentinel strings and verify fail-closed
rejection with no usable output or raw response leakage:

- `truncated-inner-json-mid-surrogate-escape`: valid HTTP envelope containing
  inner structured JSON truncated inside a `\ud83c` surrogate escape.
- `truncated-http-envelope-mid-utf8-character`: HTTP response body truncated
  mid-character inside the literal UTF-8 emoji sequence.
- `incorrect-nested-nfc-precomposed-lookalike`: well-formed JSON substituting
  precomposed NFC `'caf\u00e9'` (length 4) for decomposed NFD `'cafe\u0301'`
  (length 5).
- `incorrect-nested-multiline-crlf-mismatch`: well-formed JSON replacing
  `\r\n` with `\n` inside `details.multilineNote`.
- `incorrect-nested-non-latin-homoglyph`: well-formed JSON substituting a
  Latin `e` for Cyrillic `е` inside `details.scripts.greeting`.

## What the test proves

1. **Request schema parity.** Both adapters send the exact draft-7 JSON Schema
   derived from `unicodeRoundtripSchema` (`output_config.format.schema` for
   Anthropic, `text.format.schema` for OpenAI).
2. **Roundtrip parity across encodings and split writes.** Literal UTF-8 and
   JSON-escaped responses produce identical accepted `output`, `finishReason:
'stop'`, and `usage` across both providers after chunked writes split inside
   multibyte characters and escape sequences.
3. **Strict rejection without leakage.** Truncated responses and well-formed
   JSON with superficially similar nested strings reject with `ProviderError`
   (`kind: 'output_invalid'`, no `statusCode`), yielding no usable structured
   result and never echoing raw response text or sentinel strings in the public
   error surface.
4. **Single request per case.** Every test case records `fetchCalls: 1`,
   `serverRequests: 1`, and `authorizeCalls: 1` per provider with no retry or
   repair call.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/structured-unicode-wire-roundtrip.test.ts --maxWorkers=1
```

## Offline boundary and scope

This change adds only the test file and this evidence note. All traffic stays
on owned loopback `127.0.0.1` HTTP servers with `globalThis.fetch` stubbed to
forbid outbound calls and enforce the fixed Anthropic and OpenAI request URLs,
`method: 'POST'`, and `redirect: 'error'`.

Out of scope:

- Live provider endpoints, credentials, terms approval, or Vertex/cloud
  transports.
- Changes to provider configuration, adapter runtime code, or retry/repair
  policy.
- Plain-text and streaming output schema contracts (tracked in #321).
