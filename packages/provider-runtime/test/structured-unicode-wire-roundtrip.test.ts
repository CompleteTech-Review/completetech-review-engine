import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  type ProviderFinishReason,
  type ProviderRequest,
  type ProviderUsage,
} from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

// Test-only loopback harness exercising schema-validated Unicode wire roundtrips
// across the native Anthropic and OpenAI adapters with no live endpoints.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_KEY = 'synthetic-commercial-api-key-for-owned-protocol-tests';
const ANTHROPIC_MODEL = 'claude-sonnet-4-6';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OPENAI_KEY = 'synthetic-owned-commercial-key';
const OPENAI_MODEL = 'synthetic-owned-model';

const EXACT_EMOJI = '🎉'; // U+1F389: 4-byte UTF-8 (F0 9F 8E 89), surrogate pair (\uD83C\uDF89)
const EXACT_COMBINING = 'cafe\u0301'; // NFD: e + combining acute accent (U+0301), length 5
const PRECOMPOSED_LOOKALIKE = 'caf\u00e9'; // NFC: visually identical, length 4
const EXACT_MULTILINE = 'line-one\nline-two\r\nindented:\t"quoted"\\slash';
const LF_ONLY_MULTILINE = 'line-one\nline-two\nindented:\t"quoted"\\slash';
const EXACT_NON_LATIN = '日本語・العربية・Привет';
const NON_LATIN_LOOKALIKE = '日本語・العربية・Привeт'; // Latin 'e' instead of Cyrillic 'е'

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

const unicodeRoundtripSchema = z.object({
  status: z.literal('verified'),
  details: z.object({
    emojiTag: z.literal(EXACT_EMOJI),
    decomposedLabel: z.literal(EXACT_COMBINING),
    multilineNote: z.literal(EXACT_MULTILINE),
    scripts: z.object({
      greeting: z.literal(EXACT_NON_LATIN),
      scriptCode: z.enum(['日本語', 'العربية', 'Привет']),
    }),
  }),
  items: z.array(
    z.object({
      label: z.string(),
      verified: z.boolean(),
      score: z.number(),
    }),
  ),
});

type UnicodeRoundtripPayload = z.infer<typeof unicodeRoundtripSchema>;

const EXPECTED_JSON_SCHEMA = z.toJSONSchema(unicodeRoundtripSchema, {
  target: 'draft-7',
  io: 'output',
  cycles: 'throw',
  unrepresentable: 'throw',
});

const VALID_PAYLOAD: UnicodeRoundtripPayload = {
  status: 'verified',
  details: {
    emojiTag: EXACT_EMOJI,
    decomposedLabel: EXACT_COMBINING,
    multilineNote: EXACT_MULTILINE,
    scripts: {
      greeting: EXACT_NON_LATIN,
      scriptCode: '日本語',
    },
  },
  items: [
    {
      label: 'unicode-wire-check',
      verified: true,
      score: 1,
    },
  ],
};

function encodeNonAsciiAsJsonEscapes(json: string): string {
  let out = '';
  for (let i = 0; i < json.length; i += 1) {
    const code = json.charCodeAt(i);
    if (code > 0x7f) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += json[i];
    }
  }
  return out;
}

const VALID_LITERAL_UTF8_TEXT = JSON.stringify(VALID_PAYLOAD);
const VALID_JSON_ESCAPED_TEXT = encodeNonAsciiAsJsonEscapes(VALID_LITERAL_UTF8_TEXT);

type ProviderName = 'anthropic' | 'openai';

interface ReceivedRequest {
  readonly body: Record<string, unknown>;
}

interface TransportCounts {
  readonly fetchCalls: number;
  readonly serverRequests: number;
  readonly authorizeCalls: number;
}

type NormalizedOutcome =
  | {
      readonly ok: true;
      readonly output: UnicodeRoundtripPayload;
      readonly text: string;
      readonly finishReason: ProviderFinishReason;
      readonly usage: ProviderUsage;
    }
  | {
      readonly ok: false;
      readonly isProviderError: boolean;
      readonly kind: string | undefined;
      readonly statusCode: number | undefined;
      readonly rawTextLeaked: boolean;
      readonly sentinelLeaked: boolean;
    };

interface CaseRun {
  readonly provider: ProviderName;
  readonly outcome: NormalizedOutcome;
  readonly schemaSent: unknown;
  readonly transport: TransportCounts;
}

interface WireCase {
  readonly id: string;
  readonly rawText: string;
  readonly sentinel?: string;
  readonly expectedOutput?: UnicodeRoundtripPayload;
  readonly truncateEnvelopeAfter?: string;
  readonly splitChunks: (wireBytes: Buffer) => Buffer[];
}

function splitAtByteOffsets(bytes: Buffer, offsets: readonly number[]): Buffer[] {
  const uniqueSorted = [...new Set(offsets.filter((o) => o > 0 && o < bytes.length))].sort(
    (a, b) => a - b,
  );
  const chunks: Buffer[] = [];
  let start = 0;
  for (const offset of uniqueSorted) {
    chunks.push(bytes.subarray(start, offset));
    start = offset;
  }
  chunks.push(bytes.subarray(start));
  return chunks;
}

function findOffset(bytes: Buffer, needle: Buffer, delta: number, label: string): number {
  const index = bytes.indexOf(needle);
  if (index === -1) {
    throw new Error(`Expected byte sequence for ${label} in wire payload`);
  }
  return index + delta;
}

function splitInsideUtf8Sequences(wireBytes: Buffer): Buffer[] {
  const emojiBytes = Buffer.from(EXACT_EMOJI, 'utf8'); // 4 bytes: F0 9F 8E 89
  const combiningBytes = Buffer.from('\u0301', 'utf8'); // 2 bytes: CC 81
  const cjkBytes = Buffer.from('日', 'utf8'); // 3 bytes: E6 97 A5
  const arabicBytes = Buffer.from('ع', 'utf8'); // 2 bytes: D8 B9
  return splitAtByteOffsets(wireBytes, [
    findOffset(wireBytes, emojiBytes, 2, 'emoji surrogate UTF-8 midpoint'),
    findOffset(wireBytes, combiningBytes, 1, 'combining accent UTF-8 midpoint'),
    findOffset(wireBytes, cjkBytes, 1, 'CJK UTF-8 lead/continuation split'),
    findOffset(wireBytes, cjkBytes, 2, 'CJK UTF-8 continuation split'),
    findOffset(wireBytes, arabicBytes, 1, 'Arabic UTF-8 midpoint'),
  ]);
}

function splitInsideJsonEscapes(wireBytes: Buffer): Buffer[] {
  // Inside the outer JSON envelope string, backslashes from inner JSON escapes are doubled.
  const surrogatePair = Buffer.from('\\\\ud83c\\\\udf89', 'ascii');
  const combiningEscape = Buffer.from('\\\\u0301', 'ascii');
  const crlfEscape = Buffer.from('\\\\r\\\\n', 'ascii');
  const cjkEscape = Buffer.from('\\\\u65e5', 'ascii');
  return splitAtByteOffsets(wireBytes, [
    findOffset(wireBytes, surrogatePair, 3, 'high surrogate escape midpoint'),
    findOffset(wireBytes, surrogatePair, 7, 'surrogate pair boundary'),
    findOffset(wireBytes, surrogatePair, 10, 'low surrogate escape midpoint'),
    findOffset(wireBytes, combiningEscape, 4, 'combining escape midpoint'),
    findOffset(wireBytes, crlfEscape, 2, 'CRLF escape midpoint'),
    findOffset(wireBytes, cjkEscape, 4, 'CJK escape midpoint'),
  ]);
}

function anthropicEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'msg_owned_unicode_roundtrip',
    type: 'message',
    role: 'assistant',
    model: ANTHROPIC_MODEL,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 2, output_tokens: 3 },
  };
}

function openaiEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'resp_owned_unicode_roundtrip',
    object: 'response',
    model: OPENAI_MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_owned_unicode_roundtrip',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
  };
}

async function writeChunkedResponse(
  response: ServerResponse,
  chunks: readonly Buffer[],
): Promise<void> {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.flushHeaders();
  for (const chunk of chunks) {
    response.write(chunk);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  response.end();
}

function extractSentSchema(provider: ProviderName, request: ReceivedRequest | undefined): unknown {
  if (!request) return undefined;
  if (provider === 'anthropic') {
    const config = request.body['output_config'] as { format?: { schema?: unknown } } | undefined;
    return config?.format?.schema;
  }
  const text = request.body['text'] as { format?: { schema?: unknown } } | undefined;
  return text?.format?.schema;
}

function publicErrorSurface(error: unknown): string {
  const parts: string[] = [String(error)];
  if (error instanceof Error) {
    parts.push(error.name, error.message);
  }
  if (error && typeof error === 'object') {
    parts.push(JSON.stringify(error));
    for (const [key, value] of Object.entries(error)) {
      parts.push(`${key}:${String(value)}`);
    }
  }
  return parts.join('\n');
}

async function startLocalTransport(
  provider: ProviderName,
  wireCase: WireCase,
): Promise<{
  readonly requests: ReceivedRequest[];
  readonly fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
  readonly chunksWritten: number[][];
}> {
  const expectedUrl = provider === 'anthropic' ? ANTHROPIC_URL : OPENAI_URL;
  const targetPath = provider === 'anthropic' ? '/v1/messages' : '/v1/responses';
  const requests: ReceivedRequest[] = [];
  const handlerErrors: unknown[] = [];
  const chunksWritten: number[][] = [];

  const server = createServer(async (request, response) => {
    try {
      const bodyChunks: Buffer[] = [];
      for await (const chunk of request) bodyChunks.push(Buffer.from(chunk));
      requests.push({
        body: JSON.parse(Buffer.concat(bodyChunks).toString('utf8')) as Record<string, unknown>,
      });

      const envelope =
        provider === 'anthropic'
          ? anthropicEnvelope(wireCase.rawText)
          : openaiEnvelope(wireCase.rawText);
      let wireBytes = Buffer.from(JSON.stringify(envelope), 'utf8');
      if (wireCase.truncateEnvelopeAfter !== undefined) {
        const marker = Buffer.from(wireCase.truncateEnvelopeAfter, 'utf8');
        const cut = findOffset(wireBytes, marker, 1, 'envelope truncation marker');
        wireBytes = wireBytes.subarray(0, cut);
      }

      const chunks = wireCase.splitChunks(wireBytes);
      chunksWritten.push(chunks.map((chunk) => chunk.length));
      await writeChunkedResponse(response, chunks);
    } catch (error) {
      handlerErrors.push(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  disposers.push(async () => {
    await new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    });
    expect(handlerErrors).toEqual([]);
  });

  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    expect(String(input)).toBe(expectedUrl);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('error');
    return nativeFetch(`${origin}${targetPath}`, init);
  });
  vi.stubGlobal('fetch', fetch);

  return { requests, fetch, chunksWritten };
}

async function runProviderCase(
  provider: ProviderName,
  wireCase: WireCase,
): Promise<CaseRun & { readonly chunksWritten: number[][] }> {
  const transport = await startLocalTransport(provider, wireCase);
  const authorize = vi.fn(async () => {});
  const adapter =
    provider === 'anthropic'
      ? new AnthropicProviderAdapter({
          apiKey: ANTHROPIC_KEY,
          authorize,
        })
      : new OpenAIProviderAdapter({
          apiKey: OPENAI_KEY,
          model: OPENAI_MODEL,
          authorize,
        });

  const request: ProviderRequest<UnicodeRoundtripPayload> = {
    model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
    messages: [{ role: 'user', content: 'Synthetic Unicode wire roundtrip input.' }],
    maxOutputTokens: 256,
    structuredOutput: {
      name: 'unicode_roundtrip',
      schema: unicodeRoundtripSchema,
    },
  };

  let outcome: NormalizedOutcome;
  try {
    const response = await adapter.invoke(request);
    if (response.output === undefined) {
      throw new Error('Expected structured output when request succeeded');
    }
    outcome = {
      ok: true,
      output: response.output,
      text: response.text,
      finishReason: response.finishReason,
      usage: response.usage,
    };
  } catch (error) {
    const surface = publicErrorSurface(error);
    outcome = {
      ok: false,
      isProviderError: error instanceof ProviderError,
      kind: error instanceof ProviderError ? error.kind : undefined,
      statusCode: error instanceof ProviderError ? error.statusCode : undefined,
      rawTextLeaked: surface.includes(wireCase.rawText),
      sentinelLeaked: wireCase.sentinel !== undefined && surface.includes(wireCase.sentinel),
    };
  }

  return {
    provider,
    outcome,
    schemaSent: extractSentSchema(provider, transport.requests[0]),
    transport: {
      fetchCalls: transport.fetch.mock.calls.length,
      serverRequests: transport.requests.length,
      authorizeCalls: authorize.mock.calls.length,
    },
    chunksWritten: transport.chunksWritten,
  };
}

const VALID_LITERAL_CASE: WireCase = {
  id: 'valid-literal-utf8-split-multibyte',
  rawText: VALID_LITERAL_UTF8_TEXT,
  expectedOutput: VALID_PAYLOAD,
  splitChunks: splitInsideUtf8Sequences,
};

const VALID_ESCAPED_CASE: WireCase = {
  id: 'valid-json-escapes-split-sequences',
  rawText: VALID_JSON_ESCAPED_TEXT,
  expectedOutput: VALID_PAYLOAD,
  splitChunks: splitInsideJsonEscapes,
};

const INVALID_CASES: readonly WireCase[] = [
  {
    id: 'truncated-inner-json-mid-surrogate-escape',
    sentinel: 'RAW_SENTINEL_TRUNCATED_ESCAPE',
    rawText:
      '{"status":"verified","items":[{"label":"RAW_SENTINEL_TRUNCATED_ESCAPE","verified":true,"score":1}],"details":{"emojiTag":"\\ud83c',
    splitChunks: (bytes) =>
      splitAtByteOffsets(bytes, [
        findOffset(bytes, Buffer.from('\\\\ud83c', 'ascii'), 3, 'truncated escape midpoint'),
      ]),
  },
  {
    id: 'truncated-http-envelope-mid-utf8-character',
    sentinel: 'RAW_SENTINEL_TRUNCATED_ENVELOPE',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      items: [{ label: 'RAW_SENTINEL_TRUNCATED_ENVELOPE', verified: true, score: 1 }],
    }),
    truncateEnvelopeAfter: EXACT_EMOJI,
    splitChunks: (bytes) => splitAtByteOffsets(bytes, [Math.floor(bytes.length / 2)]),
  },
  {
    id: 'incorrect-nested-nfc-precomposed-lookalike',
    sentinel: 'RAW_SENTINEL_NFC_LOOKALIKE',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      details: {
        ...VALID_PAYLOAD.details,
        decomposedLabel: PRECOMPOSED_LOOKALIKE,
      },
      items: [{ label: 'RAW_SENTINEL_NFC_LOOKALIKE', verified: true, score: 1 }],
    }),
    splitChunks: (bytes) =>
      splitAtByteOffsets(bytes, [
        findOffset(bytes, Buffer.from(EXACT_EMOJI, 'utf8'), 2, 'emoji UTF-8 midpoint'),
        findOffset(bytes, Buffer.from('\u00e9', 'utf8'), 1, 'precomposed e-acute UTF-8 midpoint'),
        findOffset(bytes, Buffer.from('日', 'utf8'), 1, 'CJK UTF-8 lead/continuation split'),
      ]),
  },
  {
    id: 'incorrect-nested-multiline-crlf-mismatch',
    sentinel: 'RAW_SENTINEL_CRLF_MISMATCH',
    rawText: encodeNonAsciiAsJsonEscapes(
      JSON.stringify({
        ...VALID_PAYLOAD,
        details: {
          ...VALID_PAYLOAD.details,
          multilineNote: LF_ONLY_MULTILINE,
        },
        items: [{ label: 'RAW_SENTINEL_CRLF_MISMATCH', verified: true, score: 1 }],
      }),
    ),
    splitChunks: (bytes) =>
      splitAtByteOffsets(bytes, [
        findOffset(bytes, Buffer.from('\\\\ud83c\\\\udf89', 'ascii'), 7, 'surrogate pair boundary'),
        findOffset(bytes, Buffer.from('\\\\u0301', 'ascii'), 4, 'combining escape midpoint'),
        findOffset(bytes, Buffer.from('\\\\n', 'ascii'), 2, 'LF escape midpoint'),
        findOffset(bytes, Buffer.from('\\\\u65e5', 'ascii'), 4, 'CJK escape midpoint'),
      ]),
  },
  {
    id: 'incorrect-nested-non-latin-homoglyph',
    sentinel: 'RAW_SENTINEL_HOMOGLYPH_MISMATCH',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      details: {
        ...VALID_PAYLOAD.details,
        scripts: {
          ...VALID_PAYLOAD.details.scripts,
          greeting: NON_LATIN_LOOKALIKE,
        },
      },
      items: [{ label: 'RAW_SENTINEL_HOMOGLYPH_MISMATCH', verified: true, score: 1 }],
    }),
    splitChunks: splitInsideUtf8Sequences,
  },
];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('outbound fetch forbidden');
    }),
  );
});

afterEach(async () => {
  const results = await Promise.allSettled(
    disposers
      .splice(0)
      .reverse()
      .map((dispose) => dispose()),
  );
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
});

describe('Structured Unicode wire roundtrip (offline loopback transports)', () => {
  it('accepts identical parsed values across literal UTF-8 and JSON escape encodings with split writes', async () => {
    // Sanity check that the two wire encodings are distinct on the wire yet decode identically.
    expect(VALID_JSON_ESCAPED_TEXT).not.toBe(VALID_LITERAL_UTF8_TEXT);
    expect(VALID_JSON_ESCAPED_TEXT).toContain('\\ud83c\\udf89');
    expect(VALID_JSON_ESCAPED_TEXT).toContain('\\u0301');
    expect(VALID_JSON_ESCAPED_TEXT).toContain('\\r\\n');
    expect(EXACT_COMBINING).not.toBe(PRECOMPOSED_LOOKALIKE);
    expect(EXACT_COMBINING.length).toBe(5);
    expect(PRECOMPOSED_LOOKALIKE.length).toBe(4);
    expect(JSON.parse(VALID_JSON_ESCAPED_TEXT)).toEqual(VALID_PAYLOAD);

    const anthropicLiteral = await runProviderCase('anthropic', VALID_LITERAL_CASE);
    const openaiLiteral = await runProviderCase('openai', VALID_LITERAL_CASE);
    const anthropicEscaped = await runProviderCase('anthropic', VALID_ESCAPED_CASE);
    const openaiEscaped = await runProviderCase('openai', VALID_ESCAPED_CASE);

    for (const run of [anthropicLiteral, openaiLiteral, anthropicEscaped, openaiEscaped]) {
      expect(run.schemaSent).toEqual(EXPECTED_JSON_SCHEMA);
      expect(run.transport).toEqual({
        fetchCalls: 1,
        serverRequests: 1,
        authorizeCalls: 1,
      });
      // Confirm transport actually split each response into multiple writes.
      expect(run.chunksWritten[0]?.length).toBeGreaterThan(5);
    }

    expect(anthropicLiteral.outcome).toEqual(openaiLiteral.outcome);
    expect(anthropicEscaped.outcome).toEqual(openaiEscaped.outcome);

    expect(anthropicLiteral.outcome).toEqual({
      ok: true,
      output: VALID_PAYLOAD,
      text: VALID_LITERAL_UTF8_TEXT,
      finishReason: 'stop',
      usage: { inputTokens: 2, outputTokens: 3 },
    });
    expect(anthropicEscaped.outcome).toEqual({
      ok: true,
      output: VALID_PAYLOAD,
      text: VALID_JSON_ESCAPED_TEXT,
      finishReason: 'stop',
      usage: { inputTokens: 2, outputTokens: 3 },
    });

    if (!anthropicLiteral.outcome.ok || !anthropicEscaped.outcome.ok) {
      throw new Error('Expected both encodings to succeed');
    }
    expect(anthropicEscaped.outcome.output).toEqual(anthropicLiteral.outcome.output);
    expect(anthropicEscaped.outcome.finishReason).toBe(anthropicLiteral.outcome.finishReason);
    expect(anthropicEscaped.outcome.usage).toEqual(anthropicLiteral.outcome.usage);
  });

  it.each(INVALID_CASES)(
    'rejects $id without usable output or raw response leakage on either provider',
    async (wireCase) => {
      const anthropic = await runProviderCase('anthropic', wireCase);
      const openai = await runProviderCase('openai', wireCase);

      expect(anthropic.schemaSent).toEqual(EXPECTED_JSON_SCHEMA);
      expect(openai.schemaSent).toEqual(EXPECTED_JSON_SCHEMA);

      expect(anthropic.transport).toEqual({
        fetchCalls: 1,
        serverRequests: 1,
        authorizeCalls: 1,
      });
      expect(openai.transport).toEqual({
        fetchCalls: 1,
        serverRequests: 1,
        authorizeCalls: 1,
      });

      expect(anthropic.outcome).toEqual({
        ok: false,
        isProviderError: true,
        kind: 'output_invalid',
        statusCode: undefined,
        rawTextLeaked: false,
        sentinelLeaked: false,
      });
      expect(openai.outcome).toEqual(anthropic.outcome);
    },
  );
});
