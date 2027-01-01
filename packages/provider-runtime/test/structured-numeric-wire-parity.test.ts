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
// structured-output invocation paths for nested numeric payloads without live
// endpoints, provider settings, streaming policy, or raw response handling.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_KEY = 'synthetic-commercial-api-key-for-owned-protocol-tests';
const ANTHROPIC_MODEL = 'claude-sonnet-4-6';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OPENAI_KEY = 'synthetic-owned-commercial-key';
const OPENAI_MODEL = 'synthetic-owned-model';

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

// Uses only unconstrained z.number() and other constructs supported by both
// native adapters (draft-7 JSON Schema, OpenAI strict mode with all properties
// required) and core compileStructuredSchema / parseStructuredOutput.
const numericReportSchema = z.object({
  reportId: z.string(),
  summary: z.object({
    totalFindings: z.number(),
    aggregateDelta: z.number(),
  }),
  findings: z.array(
    z.object({
      id: z.string(),
      line: z.number(),
      score: z.number(),
      delta: z.number(),
      notes: z.string(),
    }),
  ),
});

type NumericReport = z.infer<typeof numericReportSchema>;

const EXPECTED_JSON_SCHEMA = z.toJSONSchema(numericReportSchema, {
  target: 'draft-7',
  io: 'output',
  cycles: 'throw',
  unrepresentable: 'throw',
});

type FixtureCategory =
  | 'valid_finite_fractions_and_negatives'
  | 'valid_exponent_notation'
  | 'valid_mixed_numeric_forms'
  | 'quoted_number'
  | 'null_number'
  | 'malformed_json_number'
  | 'non_json_numeric_token'
  | 'exponent_overflow_to_infinity';

interface NumericWireFixture {
  readonly id: string;
  readonly category: FixtureCategory;
  readonly rawText: string;
  readonly expectedValid: boolean;
  readonly sentinels?: readonly string[];
  readonly forbiddenFragments?: readonly string[];
  readonly expectedOutput?: NumericReport;
}

const VALID_FRACTIONS_AND_NEGATIVES_RAW =
  '{"reportId":"report-fractions-negatives",' +
  '"summary":{"totalFindings":3,"aggregateDelta":-12.75},' +
  '"findings":[' +
  '{"id":"F-001","line":12,"score":0.25,"delta":-0.5,"notes":"finite fraction and negative"},' +
  '{"id":"F-002","line":48,"score":12.75,"delta":-12.25,"notes":"negative fractional delta"},' +
  '{"id":"F-003","line":100,"score":0,"delta":-100,"notes":"zero score and negative integer"}' +
  ']}';

const VALID_FRACTIONS_AND_NEGATIVES_EXPECTED: NumericReport = {
  reportId: 'report-fractions-negatives',
  summary: { totalFindings: 3, aggregateDelta: -12.75 },
  findings: [
    { id: 'F-001', line: 12, score: 0.25, delta: -0.5, notes: 'finite fraction and negative' },
    { id: 'F-002', line: 48, score: 12.75, delta: -12.25, notes: 'negative fractional delta' },
    { id: 'F-003', line: 100, score: 0, delta: -100, notes: 'zero score and negative integer' },
  ],
};

const VALID_EXPONENT_RAW =
  '{"reportId":"report-exponent-notation",' +
  '"summary":{"totalFindings":3,"aggregateDelta":-3.95e1},' +
  '"findings":[' +
  '{"id":"F-001","line":1e2,"score":2.5E-3,"delta":1.5e-6,"notes":"lowercase and uppercase exponents"},' +
  '{"id":"F-002","line":2E+1,"score":0e0,"delta":-4.2e+1,"notes":"signed positive and zero exponents"},' +
  '{"id":"F-003","line":3e0,"score":9.5e1,"delta":2.5e0,"notes":"zero and positive exponents"}' +
  ']}';

const VALID_EXPONENT_EXPECTED: NumericReport = {
  reportId: 'report-exponent-notation',
  summary: { totalFindings: 3, aggregateDelta: -39.5 },
  findings: [
    {
      id: 'F-001',
      line: 100,
      score: 0.0025,
      delta: 0.0000015,
      notes: 'lowercase and uppercase exponents',
    },
    {
      id: 'F-002',
      line: 20,
      score: 0,
      delta: -42,
      notes: 'signed positive and zero exponents',
    },
    {
      id: 'F-003',
      line: 3,
      score: 95,
      delta: 2.5,
      notes: 'zero and positive exponents',
    },
  ],
};

const VALID_MIXED_NUMERIC_RAW =
  '{"reportId":"report-mixed-numeric",' +
  '"summary":{"totalFindings":3,"aggregateDelta":1.25e-1},' +
  '"findings":[' +
  '{"id":"F-001","line":7,"score":0.001,"delta":-3.5e-1,"notes":"small positive and negative exponent"},' +
  '{"id":"F-002","line":14,"score":99.95,"delta":0.475,"notes":"decimal fraction"},' +
  '{"id":"F-003","line":21,"score":1E+0,"delta":0,"notes":"unit exponent and zero"}' +
  ']}';

const VALID_MIXED_NUMERIC_EXPECTED: NumericReport = {
  reportId: 'report-mixed-numeric',
  summary: { totalFindings: 3, aggregateDelta: 0.125 },
  findings: [
    {
      id: 'F-001',
      line: 7,
      score: 0.001,
      delta: -0.35,
      notes: 'small positive and negative exponent',
    },
    { id: 'F-002', line: 14, score: 99.95, delta: 0.475, notes: 'decimal fraction' },
    { id: 'F-003', line: 21, score: 1, delta: 0, notes: 'unit exponent and zero' },
  ],
};

function reportWithTail(
  reportId: string,
  headSentinel: string,
  tailLine: string,
  tailScore: string,
  tailDelta: string,
  tailSentinel: string,
): string {
  return (
    `{"reportId":"${reportId}",` +
    '"summary":{"totalFindings":3,"aggregateDelta":-0.25},' +
    '"findings":[' +
    `{"id":"F-001","line":10,"score":0.5,"delta":-0.25,"notes":"${headSentinel}"},` +
    '{"id":"F-002","line":20,"score":1.5e-2,"delta":0.75,"notes":"valid middle finding"},' +
    `{"id":"F-003","line":${tailLine},"score":${tailScore},"delta":${tailDelta},"notes":"${tailSentinel}"}` +
    ']}'
  );
}

const NUMERIC_WIRE_FIXTURES: readonly NumericWireFixture[] = [
  {
    id: 'valid-finite-fractions-and-negatives',
    category: 'valid_finite_fractions_and_negatives',
    rawText: VALID_FRACTIONS_AND_NEGATIVES_RAW,
    expectedValid: true,
    expectedOutput: VALID_FRACTIONS_AND_NEGATIVES_EXPECTED,
  },
  {
    id: 'valid-exponent-notation',
    category: 'valid_exponent_notation',
    rawText: VALID_EXPONENT_RAW,
    expectedValid: true,
    expectedOutput: VALID_EXPONENT_EXPECTED,
  },
  {
    id: 'valid-mixed-numeric-forms',
    category: 'valid_mixed_numeric_forms',
    rawText: VALID_MIXED_NUMERIC_RAW,
    expectedValid: true,
    expectedOutput: VALID_MIXED_NUMERIC_EXPECTED,
  },
  {
    id: 'quoted-nested-number',
    category: 'quoted_number',
    sentinels: ['RAW_SENTINEL_HEAD_QUOTED', 'RAW_SENTINEL_TAIL_QUOTED'],
    forbiddenFragments: ['"0.75"'],
    rawText: reportWithTail(
      'report-quoted-score',
      'RAW_SENTINEL_HEAD_QUOTED',
      '30',
      '"0.75"',
      '0',
      'RAW_SENTINEL_TAIL_QUOTED',
    ),
    expectedValid: false,
  },
  {
    id: 'null-nested-number',
    category: 'null_number',
    sentinels: ['RAW_SENTINEL_HEAD_NULL_NUM', 'RAW_SENTINEL_TAIL_NULL_NUM'],
    rawText: reportWithTail(
      'report-null-line',
      'RAW_SENTINEL_HEAD_NULL_NUM',
      'null',
      '0.5',
      '0',
      'RAW_SENTINEL_TAIL_NULL_NUM',
    ),
    expectedValid: false,
  },
  {
    id: 'malformed-leading-zero-number',
    category: 'malformed_json_number',
    sentinels: ['RAW_SENTINEL_HEAD_LEADING_ZERO', 'RAW_SENTINEL_TAIL_LEADING_ZERO'],
    forbiddenFragments: ['"line":01'],
    rawText: reportWithTail(
      'report-leading-zero',
      'RAW_SENTINEL_HEAD_LEADING_ZERO',
      '01',
      '0.5',
      '0',
      'RAW_SENTINEL_TAIL_LEADING_ZERO',
    ),
    expectedValid: false,
  },
  {
    id: 'malformed-trailing-decimal-number',
    category: 'malformed_json_number',
    sentinels: ['RAW_SENTINEL_HEAD_TRAILING_DOT', 'RAW_SENTINEL_TAIL_TRAILING_DOT'],
    forbiddenFragments: ['"score":1.'],
    rawText: reportWithTail(
      'report-trailing-dot',
      'RAW_SENTINEL_HEAD_TRAILING_DOT',
      '30',
      '1.',
      '0',
      'RAW_SENTINEL_TAIL_TRAILING_DOT',
    ),
    expectedValid: false,
  },
  {
    id: 'malformed-leading-plus-number',
    category: 'malformed_json_number',
    sentinels: ['RAW_SENTINEL_HEAD_LEADING_PLUS', 'RAW_SENTINEL_TAIL_LEADING_PLUS'],
    forbiddenFragments: ['+1.5'],
    rawText: reportWithTail(
      'report-leading-plus',
      'RAW_SENTINEL_HEAD_LEADING_PLUS',
      '30',
      '0.5',
      '+1.5',
      'RAW_SENTINEL_TAIL_LEADING_PLUS',
    ),
    expectedValid: false,
  },
  {
    id: 'malformed-bare-decimal-number',
    category: 'malformed_json_number',
    sentinels: ['RAW_SENTINEL_HEAD_BARE_DOT', 'RAW_SENTINEL_TAIL_BARE_DOT'],
    forbiddenFragments: ['"score":.5'],
    rawText: reportWithTail(
      'report-bare-dot',
      'RAW_SENTINEL_HEAD_BARE_DOT',
      '30',
      '.5',
      '0',
      'RAW_SENTINEL_TAIL_BARE_DOT',
    ),
    expectedValid: false,
  },
  {
    id: 'malformed-exponent-missing-digits',
    category: 'malformed_json_number',
    sentinels: ['RAW_SENTINEL_HEAD_BAD_EXP', 'RAW_SENTINEL_TAIL_BAD_EXP'],
    forbiddenFragments: ['"delta":1e'],
    rawText: reportWithTail(
      'report-bad-exponent',
      'RAW_SENTINEL_HEAD_BAD_EXP',
      '30',
      '0.5',
      '1e',
      'RAW_SENTINEL_TAIL_BAD_EXP',
    ),
    expectedValid: false,
  },
  {
    id: 'non-json-nan-token',
    category: 'non_json_numeric_token',
    sentinels: ['RAW_SENTINEL_HEAD_NAN', 'RAW_SENTINEL_TAIL_NAN'],
    forbiddenFragments: ['NaN'],
    rawText: reportWithTail(
      'report-nan-token',
      'RAW_SENTINEL_HEAD_NAN',
      '30',
      'NaN',
      '0',
      'RAW_SENTINEL_TAIL_NAN',
    ),
    expectedValid: false,
  },
  {
    id: 'non-json-infinity-token',
    category: 'non_json_numeric_token',
    sentinels: ['RAW_SENTINEL_HEAD_INF', 'RAW_SENTINEL_TAIL_INF'],
    forbiddenFragments: ['Infinity'],
    rawText: reportWithTail(
      'report-infinity-token',
      'RAW_SENTINEL_HEAD_INF',
      '30',
      'Infinity',
      '0',
      'RAW_SENTINEL_TAIL_INF',
    ),
    expectedValid: false,
  },
  {
    id: 'exponent-overflow-positive-infinity',
    category: 'exponent_overflow_to_infinity',
    sentinels: ['RAW_SENTINEL_HEAD_POS_OVERFLOW', 'RAW_SENTINEL_TAIL_POS_OVERFLOW'],
    forbiddenFragments: ['1e309', 'Infinity'],
    rawText: reportWithTail(
      'report-pos-overflow',
      'RAW_SENTINEL_HEAD_POS_OVERFLOW',
      '30',
      '1e309',
      '0',
      'RAW_SENTINEL_TAIL_POS_OVERFLOW',
    ),
    expectedValid: false,
  },
  {
    id: 'exponent-overflow-negative-infinity',
    category: 'exponent_overflow_to_infinity',
    sentinels: ['RAW_SENTINEL_HEAD_NEG_OVERFLOW', 'RAW_SENTINEL_TAIL_NEG_OVERFLOW'],
    forbiddenFragments: ['-1e309', 'Infinity'],
    rawText: reportWithTail(
      'report-neg-overflow',
      'RAW_SENTINEL_HEAD_NEG_OVERFLOW',
      '30',
      '0.5',
      '-1e309',
      'RAW_SENTINEL_TAIL_NEG_OVERFLOW',
    ),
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

interface RejectionSnapshot {
  readonly ok: false;
  readonly isProviderError: boolean;
  readonly kind: string | undefined;
  readonly retryable: boolean | undefined;
  readonly statusCode: number | undefined;
  readonly hasExactSanitizedMessage: boolean;
  readonly rawTextLeaked: boolean;
  readonly leakedSentinels: readonly string[];
  readonly leakedFragments: readonly string[];
}

type NormalizedOutcome =
  | {
      readonly ok: true;
      readonly output: NumericReport;
      readonly text: string;
      readonly finishReason: ProviderFinishReason;
      readonly usage: ProviderUsage;
    }
  | RejectionSnapshot;

type CoreParseOutcome = { readonly ok: true; readonly output: NumericReport } | RejectionSnapshot;

interface CaseRun {
  readonly provider: ProviderName;
  readonly fixtureId: string;
  readonly outcome: NormalizedOutcome;
  readonly schemaSent: unknown;
  readonly transport: TransportCounts;
}

function anthropicEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'msg_owned_numeric_wire_parity',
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
    id: 'resp_owned_numeric_wire_parity',
    object: 'response',
    model: OPENAI_MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_owned_numeric_wire_parity',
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

function findMatches(surface: string, needles?: readonly string[]): readonly string[] {
  if (!needles) return [];
  return needles.filter((needle) => surface.includes(needle));
}

function snapshotRejection(
  provider: string,
  expectedKind: 'output_invalid' | 'invalid_request',
  error: unknown,
  fixture?: Pick<NumericWireFixture, 'rawText' | 'sentinels' | 'forbiddenFragments'>,
): RejectionSnapshot {
  const surface = publicErrorSurface(error);
  const isProviderError = error instanceof ProviderError;
  return {
    ok: false,
    isProviderError,
    kind: isProviderError ? error.kind : undefined,
    retryable: isProviderError ? error.retryable : undefined,
    statusCode: isProviderError ? error.statusCode : undefined,
    hasExactSanitizedMessage:
      isProviderError && error.message === `${provider} call failed: ${expectedKind}`,
    rawTextLeaked: fixture ? surface.includes(fixture.rawText) : false,
    leakedSentinels: findMatches(surface, fixture?.sentinels),
    leakedFragments: findMatches(surface, fixture?.forbiddenFragments),
  };
}

async function runCoreParse(fixture: NumericWireFixture): Promise<CoreParseOutcome> {
  try {
    const output = await parseStructuredOutput('core-ref', numericReportSchema, fixture.rawText);
    return { ok: true, output };
  } catch (error) {
    return snapshotRejection('core-ref', 'output_invalid', error, fixture);
  }
}

async function startLocalTransport(
  provider: ProviderName,
  rawText: string,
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
        provider === 'anthropic' ? anthropicEnvelope(rawText) : openaiEnvelope(rawText);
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
  fixture: NumericWireFixture,
): Promise<CaseRun> {
  const transport = await startLocalTransport(provider, fixture.rawText);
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

  const request: ProviderRequest<NumericReport> = {
    model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
    messages: [{ role: 'user', content: 'Synthetic nested numeric structured-output fixture.' }],
    maxOutputTokens: 256,
    structuredOutput: {
      name: 'numeric_report',
      schema: numericReportSchema,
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
    outcome = snapshotRejection(provider, 'output_invalid', error, fixture);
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

const EXPECTED_REJECTION: RejectionSnapshot = {
  ok: false,
  isProviderError: true,
  kind: 'output_invalid',
  retryable: false,
  statusCode: undefined,
  hasExactSanitizedMessage: true,
  rawTextLeaked: false,
  leakedSentinels: [],
  leakedFragments: [],
};

describe('Structured numeric wire parity (offline loopback transports)', () => {
  it.each(NUMERIC_WIRE_FIXTURES)(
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
        expect(coreOutcome).toEqual(EXPECTED_REJECTION);
        expect(anthropic.outcome).toEqual(EXPECTED_REJECTION);
      }
    },
  );

  it.each([
    { id: 'integer-check', schema: z.object({ value: z.number().int() }) },
    { id: 'min-bound-check', schema: z.object({ value: z.number().min(0) }) },
  ])(
    'rejects numeric schema with checks ($id) as invalid_request before any transport call',
    async ({ schema }) => {
      let coreRejection: RejectionSnapshot | undefined;
      try {
        await parseStructuredOutput('core-ref', schema, '{"value":1}');
      } catch (error) {
        coreRejection = snapshotRejection('core-ref', 'invalid_request', error);
      }
      expect(coreRejection).toEqual({
        ok: false,
        isProviderError: true,
        kind: 'invalid_request',
        retryable: false,
        statusCode: undefined,
        hasExactSanitizedMessage: true,
        rawTextLeaked: false,
        leakedSentinels: [],
        leakedFragments: [],
      });

      for (const provider of ['anthropic', 'openai'] as const) {
        const transport = await startLocalTransport(provider, '{"value":1}');
        const authorize = vi.fn(async () => {});
        const adapter =
          provider === 'anthropic'
            ? new AnthropicProviderAdapter({ apiKey: ANTHROPIC_KEY, authorize })
            : new OpenAIProviderAdapter({
                apiKey: OPENAI_KEY,
                model: OPENAI_MODEL,
                authorize,
              });

        let rejection: RejectionSnapshot | undefined;
        try {
          await adapter.invoke({
            model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
            messages: [{ role: 'user', content: 'Synthetic numeric check schema test.' }],
            maxOutputTokens: 64,
            structuredOutput: { name: 'numeric_check', schema },
          });
        } catch (error) {
          rejection = snapshotRejection(provider, 'invalid_request', error);
        }

        expect(rejection).toEqual({
          ok: false,
          isProviderError: true,
          kind: 'invalid_request',
          retryable: false,
          statusCode: undefined,
          hasExactSanitizedMessage: true,
          rawTextLeaked: false,
          leakedSentinels: [],
          leakedFragments: [],
        });
        expect(transport.fetch.mock.calls.length).toBe(0);
        expect(transport.requests.length).toBe(0);
        expect(authorize.mock.calls.length).toBe(0);
      }
    },
  );
});
