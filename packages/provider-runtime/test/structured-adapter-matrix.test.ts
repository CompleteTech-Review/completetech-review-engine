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

// Test-only loopback harness exercising the native Anthropic and OpenAI
// structured-output invocation paths without live endpoints or registry setup.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_KEY = 'synthetic-commercial-api-key-for-owned-protocol-tests';
const ANTHROPIC_MODEL = 'claude-sonnet-4-6';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OPENAI_KEY = 'synthetic-owned-commercial-key';
const OPENAI_MODEL = 'synthetic-owned-model';

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

const reviewVerdictSchema = z.object({
  decision: z.enum(['approve', 'block']),
  summary: z.object({
    rationale: z.string(),
    riskLevel: z.enum(['low', 'medium', 'high']),
    findingCount: z.number(),
    metadata: z.object({
      reviewer: z.string(),
      verified: z.boolean(),
    }),
  }),
  checks: z.array(
    z.object({
      name: z.string(),
      passed: z.boolean(),
      score: z.number(),
    }),
  ),
});

type ReviewVerdict = z.infer<typeof reviewVerdictSchema>;

const EXPECTED_JSON_SCHEMA = z.toJSONSchema(reviewVerdictSchema, {
  target: 'draft-7',
  io: 'output',
  cycles: 'throw',
  unrepresentable: 'throw',
});

const VALID_PAYLOAD: ReviewVerdict = {
  decision: 'approve',
  summary: {
    rationale: 'All required checks passed for this change.',
    riskLevel: 'low',
    findingCount: 0,
    metadata: {
      reviewer: 'owned-structured-fixture',
      verified: true,
    },
  },
  checks: [
    { name: 'schema-contract', passed: true, score: 1 },
    { name: 'boundary-check', passed: true, score: 1 },
  ],
};

type FixtureCategory =
  | 'valid'
  | 'wrong_nested_type'
  | 'missing_mandatory_key'
  | 'malformed_json'
  | 'schema_incompatible_well_formed';

interface MatrixFixture {
  readonly id: string;
  readonly category: FixtureCategory;
  readonly rawText: string;
  readonly sentinel?: string;
  readonly expectedOutput?: ReviewVerdict;
}

const STRUCTURED_FIXTURES: readonly MatrixFixture[] = [
  {
    id: 'valid-nested-output',
    category: 'valid',
    rawText: JSON.stringify(VALID_PAYLOAD),
    expectedOutput: VALID_PAYLOAD,
  },
  {
    id: 'wrong-nested-scalar-type',
    category: 'wrong_nested_type',
    sentinel: 'RAW_SENTINEL_WRONG_COUNT_TYPE',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      summary: {
        ...VALID_PAYLOAD.summary,
        rationale: 'RAW_SENTINEL_WRONG_COUNT_TYPE',
        findingCount: 'zero',
      },
    }),
  },
  {
    id: 'wrong-deeply-nested-boolean-type',
    category: 'wrong_nested_type',
    sentinel: 'RAW_SENTINEL_WRONG_VERIFIED_TYPE',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      summary: {
        ...VALID_PAYLOAD.summary,
        metadata: {
          reviewer: 'RAW_SENTINEL_WRONG_VERIFIED_TYPE',
          verified: 'true',
        },
      },
    }),
  },
  {
    id: 'wrong-nested-array-item-type',
    category: 'wrong_nested_type',
    sentinel: 'RAW_SENTINEL_WRONG_CHECK_ITEM_TYPE',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      checks: [{ name: 'RAW_SENTINEL_WRONG_CHECK_ITEM_TYPE', passed: 'yes', score: 1 }],
    }),
  },
  {
    id: 'missing-top-level-mandatory-key',
    category: 'missing_mandatory_key',
    sentinel: 'RAW_SENTINEL_MISSING_CHECKS',
    rawText: JSON.stringify({
      decision: VALID_PAYLOAD.decision,
      summary: {
        ...VALID_PAYLOAD.summary,
        rationale: 'RAW_SENTINEL_MISSING_CHECKS',
      },
    }),
  },
  {
    id: 'missing-nested-mandatory-key',
    category: 'missing_mandatory_key',
    sentinel: 'RAW_SENTINEL_MISSING_METADATA_VERIFIED',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      summary: {
        ...VALID_PAYLOAD.summary,
        metadata: {
          reviewer: 'RAW_SENTINEL_MISSING_METADATA_VERIFIED',
        },
      },
    }),
  },
  {
    id: 'missing-array-item-mandatory-key',
    category: 'missing_mandatory_key',
    sentinel: 'RAW_SENTINEL_MISSING_CHECK_SCORE',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      checks: [{ name: 'RAW_SENTINEL_MISSING_CHECK_SCORE', passed: true }],
    }),
  },
  {
    id: 'malformed-truncated-json',
    category: 'malformed_json',
    sentinel: 'RAW_SENTINEL_TRUNCATED_JSON',
    rawText: '{"decision":"approve","summary":{"rationale":"RAW_SENTINEL_TRUNCATED_JSON"',
  },
  {
    id: 'malformed-trailing-text',
    category: 'malformed_json',
    sentinel: 'RAW_SENTINEL_TRAILING_GARBAGE',
    rawText: `${JSON.stringify(VALID_PAYLOAD)} RAW_SENTINEL_TRAILING_GARBAGE`,
  },
  {
    id: 'incompatible-well-formed-object',
    category: 'schema_incompatible_well_formed',
    sentinel: 'RAW_SENTINEL_UNRELATED_OBJECT',
    rawText: JSON.stringify({ ok: true, note: 'RAW_SENTINEL_UNRELATED_OBJECT' }),
  },
  {
    id: 'incompatible-well-formed-array',
    category: 'schema_incompatible_well_formed',
    sentinel: 'RAW_SENTINEL_ROOT_ARRAY',
    rawText: JSON.stringify([{ decision: 'approve', note: 'RAW_SENTINEL_ROOT_ARRAY' }]),
  },
  {
    id: 'incompatible-nested-enum-value',
    category: 'schema_incompatible_well_formed',
    sentinel: 'RAW_SENTINEL_INVALID_ENUM',
    rawText: JSON.stringify({
      ...VALID_PAYLOAD,
      summary: {
        ...VALID_PAYLOAD.summary,
        riskLevel: 'RAW_SENTINEL_INVALID_ENUM',
      },
    }),
  },
  {
    id: 'incompatible-well-formed-primitive',
    category: 'schema_incompatible_well_formed',
    sentinel: 'RAW_SENTINEL_JSON_STRING',
    rawText: JSON.stringify('RAW_SENTINEL_JSON_STRING'),
  },
  {
    id: 'incompatible-well-formed-null',
    category: 'schema_incompatible_well_formed',
    rawText: 'null',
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
      readonly output: ReviewVerdict;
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
  readonly fixtureId: string;
  readonly category: FixtureCategory;
  readonly outcome: NormalizedOutcome;
  readonly schemaSent: unknown;
  readonly transport: TransportCounts;
}

function anthropicEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'msg_owned_matrix_test',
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
    id: 'resp_owned_matrix_test',
    object: 'response',
    model: OPENAI_MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_owned_matrix_test',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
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

async function startLocalTransport(
  provider: ProviderName,
  fixture: MatrixFixture,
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

async function runProviderCase(provider: ProviderName, fixture: MatrixFixture): Promise<CaseRun> {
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

  const request: ProviderRequest<ReviewVerdict> = {
    model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
    messages: [{ role: 'user', content: 'Synthetic structured matrix input.' }],
    maxOutputTokens: 256,
    structuredOutput: {
      name: 'review_verdict',
      schema: reviewVerdictSchema,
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
      sentinelLeaked: fixture.sentinel !== undefined && surface.includes(fixture.sentinel),
    };
  }

  return {
    provider,
    fixtureId: fixture.id,
    category: fixture.category,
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

describe('Structured-output adapter matrix (offline loopback transports)', () => {
  it.each(STRUCTURED_FIXTURES)(
    'matches normalized outcome and single-call transport count for $id ($category)',
    async (fixture) => {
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

      if (fixture.category === 'valid') {
        expect(anthropic.outcome).toEqual({
          ok: true,
          output: fixture.expectedOutput,
          text: fixture.rawText,
          finishReason: 'stop',
          usage: { inputTokens: 2, outputTokens: 3 },
        });
      } else {
        expect(anthropic.outcome).toEqual({
          ok: false,
          isProviderError: true,
          kind: 'output_invalid',
          statusCode: undefined,
          rawTextLeaked: false,
          sentinelLeaked: false,
        });
      }
    },
  );

  it('records total fake transport counts equal to one request per fixture per provider', async () => {
    const totals: Record<ProviderName, TransportCounts> = {
      anthropic: { fetchCalls: 0, serverRequests: 0, authorizeCalls: 0 },
      openai: { fetchCalls: 0, serverRequests: 0, authorizeCalls: 0 },
    };

    for (const fixture of STRUCTURED_FIXTURES) {
      for (const provider of ['anthropic', 'openai'] as const) {
        const run = await runProviderCase(provider, fixture);
        expect(run.transport).toEqual({
          fetchCalls: 1,
          serverRequests: 1,
          authorizeCalls: 1,
        });
        totals[provider] = {
          fetchCalls: totals[provider].fetchCalls + run.transport.fetchCalls,
          serverRequests: totals[provider].serverRequests + run.transport.serverRequests,
          authorizeCalls: totals[provider].authorizeCalls + run.transport.authorizeCalls,
        };
      }
    }

    expect(totals).toEqual({
      anthropic: {
        fetchCalls: STRUCTURED_FIXTURES.length,
        serverRequests: STRUCTURED_FIXTURES.length,
        authorizeCalls: STRUCTURED_FIXTURES.length,
      },
      openai: {
        fetchCalls: STRUCTURED_FIXTURES.length,
        serverRequests: STRUCTURED_FIXTURES.length,
        authorizeCalls: STRUCTURED_FIXTURES.length,
      },
    });
  });
});
