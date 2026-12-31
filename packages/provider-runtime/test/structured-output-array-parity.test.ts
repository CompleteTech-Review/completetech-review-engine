import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  parseStructuredOutput,
  ProviderError,
  type ProviderFinishReason,
  type ProviderRequest,
  type ProviderUsage,
} from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

// Test-only loopback harness exercising the native Anthropic and OpenAI
// structured-output invocation paths for nested array payloads without live
// endpoints or registry setup.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_KEY = 'synthetic-commercial-api-key-for-owned-protocol-tests';
const ANTHROPIC_MODEL = 'claude-sonnet-4-6';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OPENAI_KEY = 'synthetic-owned-commercial-key';
const OPENAI_MODEL = 'synthetic-owned-model';

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

// Uses only constructs supported by both native adapters (draft-7 JSON Schema,
// OpenAI strict mode with all properties required) and core parseStructuredOutput.
const reviewBatchSchema = z.object({
  batchId: z.string(),
  summary: z.object({
    totalRecords: z.number(),
    hasBlocking: z.boolean(),
  }),
  findings: z.array(
    z.object({
      id: z.string(),
      severity: z.enum(['low', 'medium', 'high']),
      location: z.object({
        path: z.string(),
        line: z.number(),
      }),
      verified: z.boolean(),
      notes: z.string().nullable(),
      tags: z.array(z.string()),
    }),
  ),
});

type ReviewBatch = z.infer<typeof reviewBatchSchema>;
type FindingRecord = ReviewBatch['findings'][number];

const EXPECTED_JSON_SCHEMA = z.toJSONSchema(reviewBatchSchema, {
  target: 'draft-7',
  io: 'output',
  cycles: 'throw',
  unrepresentable: 'throw',
});

function makeFinding(index: number, overrides?: Partial<FindingRecord>): FindingRecord {
  return {
    id: `F-${String(index).padStart(3, '0')}`,
    severity: index % 3 === 0 ? 'high' : index % 2 === 0 ? 'medium' : 'low',
    location: {
      path: `src/module-${index}/handler.ts`,
      line: 10 + index,
    },
    verified: index % 2 === 0,
    notes: index % 4 === 0 ? null : `Synthetic finding note ${index}`,
    tags: index % 2 === 0 ? ['schema', 'parity'] : [],
    ...overrides,
  };
}

function makeBatch(findings: FindingRecord[], batchId = 'batch-owned-parity'): ReviewBatch {
  return {
    batchId,
    summary: {
      totalRecords: findings.length,
      hasBlocking: findings.some((finding) => finding.severity === 'high'),
    },
    findings,
  };
}

type FixtureCategory =
  | 'valid_empty_array'
  | 'valid_escaped_unicode'
  | 'valid_nullable_records'
  | 'later_record_shape_violation'
  | 'null_in_required_position'
  | 'malformed_final_record'
  | 'schema_invalid_final_record';

interface ArrayParityFixture {
  readonly id: string;
  readonly category: FixtureCategory;
  readonly rawText: string;
  readonly expectedValid: boolean;
  readonly sentinels?: readonly string[];
  readonly expectedOutput?: ReviewBatch;
}

const VALID_UNICODE_EXPECTED: ReviewBatch = {
  batchId: 'batch-unicode-caf\u00e9-\u4e2d\u6587',
  summary: {
    totalRecords: 2,
    hasBlocking: true,
  },
  findings: [
    {
      id: 'F-UNI-001',
      severity: 'high',
      location: {
        path: 'src/r\u00e9sum\u00e9/\u65e5\u672c\u8a9e.ts',
        line: 42,
      },
      verified: true,
      notes: 'Quoted "text" with backslash \\ and rocket \u{1F680}',
      tags: ['caf\u00e9', '\u2028line-sep\u2029'],
    },
    {
      id: 'F-UNI-002',
      severity: 'low',
      location: {
        path: 'src/plain.ts',
        line: 7,
      },
      verified: false,
      notes: null,
      tags: ['\u03b1-\u03b2'],
    },
  ],
};

// Keep explicit \uXXXX escapes on the wire so JSON decoding parity is tested.
const VALID_UNICODE_RAW =
  '{"batchId":"batch-unicode-caf\\u00e9-\\u4e2d\\u6587",' +
  '"summary":{"totalRecords":2,"hasBlocking":true},' +
  '"findings":[' +
  '{"id":"F-UNI-001","severity":"high",' +
  '"location":{"path":"src/r\\u00e9sum\\u00e9/\\u65e5\\u672c\\u8a9e.ts","line":42},' +
  '"verified":true,' +
  '"notes":"Quoted \\"text\\" with backslash \\\\ and rocket \\ud83d\\ude80",' +
  '"tags":["caf\\u00e9","\\u2028line-sep\\u2029"]},' +
  '{"id":"F-UNI-002","severity":"low",' +
  '"location":{"path":"src/plain.ts","line":7},' +
  '"verified":false,' +
  '"notes":null,' +
  '"tags":["\\u03b1-\\u03b2"]}' +
  ']}';

const VALID_NULLABLE_BATCH: ReviewBatch = makeBatch([
  makeFinding(1, { notes: null, tags: [] }),
  makeFinding(2, { notes: 'present note', tags: ['nested', 'ok'] }),
  makeFinding(3, { notes: null, tags: ['final'] }),
]);

const MANY_VALID_COUNT = 25;
const MANY_VALID_PREFIX = Array.from({ length: MANY_VALID_COUNT }, (_, idx) =>
  makeFinding(idx + 1, {
    notes: idx === 0 ? 'RAW_SENTINEL_FIRST_VALID_RECORD' : `Synthetic finding note ${idx + 1}`,
  }),
);

const ARRAY_PARITY_FIXTURES: readonly ArrayParityFixture[] = [
  {
    id: 'valid-empty-array',
    category: 'valid_empty_array',
    rawText: JSON.stringify(makeBatch([], 'batch-empty')),
    expectedValid: true,
    expectedOutput: makeBatch([], 'batch-empty'),
  },
  {
    id: 'valid-escaped-unicode-records',
    category: 'valid_escaped_unicode',
    rawText: VALID_UNICODE_RAW,
    expectedValid: true,
    expectedOutput: VALID_UNICODE_EXPECTED,
  },
  {
    id: 'valid-nullable-and-nested-tags',
    category: 'valid_nullable_records',
    rawText: JSON.stringify(VALID_NULLABLE_BATCH),
    expectedValid: true,
    expectedOutput: VALID_NULLABLE_BATCH,
  },
  {
    id: 'later-record-wrong-nested-number-type',
    category: 'later_record_shape_violation',
    sentinels: ['RAW_SENTINEL_VALID_HEAD_LINE', 'RAW_SENTINEL_BAD_LATER_LINE'],
    rawText: JSON.stringify({
      batchId: 'batch-later-line-type',
      summary: { totalRecords: 3, hasBlocking: false },
      findings: [
        makeFinding(1, { notes: 'RAW_SENTINEL_VALID_HEAD_LINE' }),
        makeFinding(2),
        {
          ...makeFinding(3, { notes: 'RAW_SENTINEL_BAD_LATER_LINE' }),
          location: { path: 'src/module-3/handler.ts', line: '42' },
        },
      ],
    }),
    expectedValid: false,
  },
  {
    id: 'later-record-missing-required-field',
    category: 'later_record_shape_violation',
    sentinels: ['RAW_SENTINEL_VALID_HEAD_MISSING', 'RAW_SENTINEL_BAD_LATER_MISSING'],
    rawText: JSON.stringify({
      batchId: 'batch-later-missing-verified',
      summary: { totalRecords: 3, hasBlocking: false },
      findings: [
        makeFinding(1, { notes: 'RAW_SENTINEL_VALID_HEAD_MISSING' }),
        makeFinding(2),
        {
          id: 'F-003',
          severity: 'medium',
          location: { path: 'src/module-3/handler.ts', line: 13 },
          notes: 'RAW_SENTINEL_BAD_LATER_MISSING',
          tags: ['schema'],
        },
      ],
    }),
    expectedValid: false,
  },
  {
    id: 'later-record-invalid-enum',
    category: 'later_record_shape_violation',
    sentinels: ['RAW_SENTINEL_VALID_HEAD_ENUM', 'RAW_SENTINEL_BAD_LATER_ENUM'],
    rawText: JSON.stringify({
      batchId: 'batch-later-bad-enum',
      summary: { totalRecords: 3, hasBlocking: true },
      findings: [
        makeFinding(1, { notes: 'RAW_SENTINEL_VALID_HEAD_ENUM' }),
        makeFinding(2),
        {
          ...makeFinding(3, { notes: 'RAW_SENTINEL_BAD_LATER_ENUM' }),
          severity: 'critical',
        },
      ],
    }),
    expectedValid: false,
  },
  {
    id: 'later-record-wrong-nested-tag-element-type',
    category: 'later_record_shape_violation',
    sentinels: ['RAW_SENTINEL_VALID_HEAD_TAG', 'RAW_SENTINEL_BAD_LATER_TAG'],
    rawText: JSON.stringify({
      batchId: 'batch-later-bad-tag',
      summary: { totalRecords: 3, hasBlocking: false },
      findings: [
        makeFinding(1, { notes: 'RAW_SENTINEL_VALID_HEAD_TAG' }),
        makeFinding(2),
        {
          ...makeFinding(3, { notes: 'RAW_SENTINEL_BAD_LATER_TAG' }),
          tags: ['valid-tag', 99],
        },
      ],
    }),
    expectedValid: false,
  },
  {
    id: 'null-in-required-top-level-field',
    category: 'null_in_required_position',
    sentinels: ['RAW_SENTINEL_NULL_BATCH_ID'],
    rawText: JSON.stringify({
      batchId: null,
      summary: { totalRecords: 1, hasBlocking: false },
      findings: [makeFinding(1, { notes: 'RAW_SENTINEL_NULL_BATCH_ID' })],
    }),
    expectedValid: false,
  },
  {
    id: 'null-in-required-array-position',
    category: 'null_in_required_position',
    sentinels: ['RAW_SENTINEL_NULL_FINDINGS'],
    rawText: JSON.stringify({
      batchId: 'RAW_SENTINEL_NULL_FINDINGS',
      summary: { totalRecords: 0, hasBlocking: false },
      findings: null,
    }),
    expectedValid: false,
  },
  {
    id: 'null-in-required-later-record-field',
    category: 'null_in_required_position',
    sentinels: ['RAW_SENTINEL_VALID_HEAD_NULL_ID', 'RAW_SENTINEL_NULL_LATER_ID'],
    rawText: JSON.stringify({
      batchId: 'batch-null-later-id',
      summary: { totalRecords: 2, hasBlocking: false },
      findings: [
        makeFinding(1, { notes: 'RAW_SENTINEL_VALID_HEAD_NULL_ID' }),
        {
          ...makeFinding(2, { notes: 'RAW_SENTINEL_NULL_LATER_ID' }),
          id: null,
        },
      ],
    }),
    expectedValid: false,
  },
  {
    id: 'null-in-required-nested-location-object',
    category: 'null_in_required_position',
    sentinels: ['RAW_SENTINEL_VALID_HEAD_NULL_LOC', 'RAW_SENTINEL_NULL_LATER_LOC'],
    rawText: JSON.stringify({
      batchId: 'batch-null-later-location',
      summary: { totalRecords: 2, hasBlocking: false },
      findings: [
        makeFinding(1, { notes: 'RAW_SENTINEL_VALID_HEAD_NULL_LOC' }),
        {
          ...makeFinding(2, { notes: 'RAW_SENTINEL_NULL_LATER_LOC' }),
          location: null,
        },
      ],
    }),
    expectedValid: false,
  },
  {
    id: 'malformed-final-record-after-many-valid',
    category: 'malformed_final_record',
    sentinels: ['RAW_SENTINEL_FIRST_VALID_RECORD', 'RAW_SENTINEL_TRUNCATED_FINAL_RECORD'],
    rawText:
      `{"batchId":"batch-many-valid-truncated-tail","summary":{"totalRecords":${MANY_VALID_COUNT + 1},"hasBlocking":true},` +
      `"findings":[${MANY_VALID_PREFIX.map((record) => JSON.stringify(record)).join(',')},` +
      '{"id":"F-026","severity":"low","location":{"path":"src/tail.ts","line":99},"verified":false,"notes":"RAW_SENTINEL_TRUNCATED_FINAL_RECORD"',
    expectedValid: false,
  },
  {
    id: 'schema-invalid-final-record-after-many-valid',
    category: 'schema_invalid_final_record',
    sentinels: ['RAW_SENTINEL_FIRST_VALID_RECORD', 'RAW_SENTINEL_SCHEMA_INVALID_FINAL'],
    rawText: JSON.stringify({
      batchId: 'batch-many-valid-bad-tail',
      summary: { totalRecords: MANY_VALID_COUNT + 1, hasBlocking: true },
      findings: [
        ...MANY_VALID_PREFIX,
        {
          ...makeFinding(MANY_VALID_COUNT + 1, { notes: 'RAW_SENTINEL_SCHEMA_INVALID_FINAL' }),
          verified: 'false',
        },
      ],
    }),
    expectedValid: false,
  },
];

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
      readonly output: ReviewBatch;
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
      readonly leakedSentinels: readonly string[];
    };

type CoreParseOutcome =
  | { readonly ok: true; readonly output: ReviewBatch }
  | {
      readonly ok: false;
      readonly isProviderError: boolean;
      readonly kind: string | undefined;
      readonly statusCode: number | undefined;
      readonly rawTextLeaked: boolean;
      readonly leakedSentinels: readonly string[];
    };

interface CaseRun {
  readonly provider: ProviderName;
  readonly fixtureId: string;
  readonly outcome: NormalizedOutcome;
  readonly schemaSent: unknown;
  readonly transport: TransportCounts;
}

function anthropicEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'msg_owned_array_parity',
    type: 'message',
    role: 'assistant',
    model: ANTHROPIC_MODEL,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 4, output_tokens: 16 },
  };
}

function openaiEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'resp_owned_array_parity',
    object: 'response',
    model: OPENAI_MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_owned_array_parity',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 4, output_tokens: 16, total_tokens: 20 },
  };
}

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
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

function findLeakedSentinels(surface: string, sentinels?: readonly string[]): readonly string[] {
  if (!sentinels) return [];
  return sentinels.filter((sentinel) => surface.includes(sentinel));
}

async function runCoreParse(fixture: ArrayParityFixture): Promise<CoreParseOutcome> {
  try {
    const output = await parseStructuredOutput('core-ref', reviewBatchSchema, fixture.rawText);
    return { ok: true, output };
  } catch (error) {
    const surface = publicErrorSurface(error);
    return {
      ok: false,
      isProviderError: error instanceof ProviderError,
      kind: error instanceof ProviderError ? error.kind : undefined,
      statusCode: error instanceof ProviderError ? error.statusCode : undefined,
      rawTextLeaked: surface.includes(fixture.rawText),
      leakedSentinels: findLeakedSentinels(surface, fixture.sentinels),
    };
  }
}

async function startLocalTransport(
  provider: ProviderName,
  fixture: ArrayParityFixture,
): Promise<{
  readonly requests: ReceivedRequest[];
  readonly fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
}> {
  const expectedUrl = provider === 'anthropic' ? ANTHROPIC_URL : OPENAI_URL;
  const targetPath = provider === 'anthropic' ? '/v1/messages' : '/v1/responses';
  const requests: ReceivedRequest[] = [];
  const handlerErrors: unknown[] = [];

  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push({
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      });
      const envelope =
        provider === 'anthropic'
          ? anthropicEnvelope(fixture.rawText)
          : openaiEnvelope(fixture.rawText);
      sendJson(response, envelope);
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

  return { requests, fetch };
}

async function runProviderCase(
  provider: ProviderName,
  fixture: ArrayParityFixture,
): Promise<CaseRun> {
  const transport = await startLocalTransport(provider, fixture);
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

  const request: ProviderRequest<ReviewBatch> = {
    model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
    messages: [{ role: 'user', content: 'Synthetic nested array structured-output fixture.' }],
    maxOutputTokens: 256,
    structuredOutput: {
      name: 'review_batch',
      schema: reviewBatchSchema,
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
      rawTextLeaked: surface.includes(fixture.rawText),
      leakedSentinels: findLeakedSentinels(surface, fixture.sentinels),
    };
  }

  return {
    provider,
    fixtureId: fixture.id,
    outcome,
    schemaSent: extractSentSchema(provider, transport.requests[0]),
    transport: {
      fetchCalls: transport.fetch.mock.calls.length,
      serverRequests: transport.requests.length,
      authorizeCalls: authorize.mock.calls.length,
    },
  };
}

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

describe('Structured-output array parity (offline loopback transports)', () => {
  it.each(ARRAY_PARITY_FIXTURES)(
    'matches core parseStructuredOutput and single-call counts for $id ($category)',
    async (fixture) => {
      const coreOutcome = await runCoreParse(fixture);
      const anthropic = await runProviderCase('anthropic', fixture);
      const openai = await runProviderCase('openai', fixture);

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

      expect(anthropic.outcome).toEqual(openai.outcome);

      if (fixture.expectedValid) {
        expect(coreOutcome).toEqual({
          ok: true,
          output: fixture.expectedOutput,
        });
        expect(anthropic.outcome).toEqual({
          ok: true,
          output: fixture.expectedOutput,
          text: fixture.rawText,
          finishReason: 'stop',
          usage: { inputTokens: 4, outputTokens: 16 },
        });
      } else {
        expect(coreOutcome).toEqual({
          ok: false,
          isProviderError: true,
          kind: 'output_invalid',
          statusCode: undefined,
          rawTextLeaked: false,
          leakedSentinels: [],
        });
        expect(anthropic.outcome).toEqual({
          ok: false,
          isProviderError: true,
          kind: 'output_invalid',
          statusCode: undefined,
          rawTextLeaked: false,
          leakedSentinels: [],
        });
      }
    },
  );
});
