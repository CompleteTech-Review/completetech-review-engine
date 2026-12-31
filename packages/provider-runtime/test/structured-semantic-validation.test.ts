import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  type ProviderFinishReason,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderUsage,
} from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

// Test-only loopback harness extending structured-adapter-matrix beyond wire
// shape errors to local cross-field semantic refinements, without live traffic
// or changes to ADR 0012 activation defaults.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_KEY = 'synthetic-commercial-api-key-for-owned-protocol-tests';
const ANTHROPIC_MODEL = 'claude-sonnet-4-6';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OPENAI_KEY = 'synthetic-owned-commercial-key';
const OPENAI_MODEL = 'synthetic-owned-model';

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

const wireFindingsReportSchema = z.object({
  status: z.enum(['clean', 'findings']),
  declaredCount: z.number(),
  hasBlocking: z.boolean(),
  summary: z.string(),
  findings: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      severity: z.enum(['low', 'medium', 'high']),
      blocking: z.boolean(),
    }),
  ),
});

type FindingsReport = z.infer<typeof wireFindingsReportSchema>;

const EXPECTED_JSON_SCHEMA = z.toJSONSchema(wireFindingsReportSchema, {
  target: 'draft-7',
  io: 'output',
  cycles: 'throw',
  unrepresentable: 'throw',
});

function createSemanticFindingsReportSchema(onRefine?: (value: FindingsReport) => void) {
  return wireFindingsReportSchema
    .refine(
      (value) => {
        onRefine?.(value);
        return value.declaredCount === value.findings.length;
      },
      { message: 'declaredCount must match findings.length' },
    )
    .refine((value) => (value.status === 'clean') === (value.findings.length === 0), {
      message: 'status must match whether findings are present',
    })
    .refine((value) => value.hasBlocking === value.findings.some((finding) => finding.blocking), {
      message: 'hasBlocking must match whether any finding is blocking',
    });
}

const semanticFindingsReportSchema = createSemanticFindingsReportSchema();

const VALID_CLEAN: FindingsReport = {
  status: 'clean',
  declaredCount: 0,
  hasBlocking: false,
  summary: 'No findings detected in synthetic fixture.',
  findings: [],
};

const VALID_WITH_BLOCKING: FindingsReport = {
  status: 'findings',
  declaredCount: 2,
  hasBlocking: true,
  summary: 'Two synthetic findings reported, one blocking.',
  findings: [
    {
      id: 'F-001',
      title: 'Missing authorization check',
      severity: 'high',
      blocking: true,
    },
    {
      id: 'F-002',
      title: 'Stale documentation comment',
      severity: 'low',
      blocking: false,
    },
  ],
};

const VALID_NON_BLOCKING: FindingsReport = {
  status: 'findings',
  declaredCount: 1,
  hasBlocking: false,
  summary: 'One non-blocking synthetic finding reported.',
  findings: [
    {
      id: 'F-003',
      title: 'Redundant local variable',
      severity: 'low',
      blocking: false,
    },
  ],
};

type FixtureCategory = 'valid' | 'semantic_invalid' | 'shape_invalid';

interface SemanticFixture {
  readonly id: string;
  readonly category: FixtureCategory;
  readonly rawText: string;
  readonly sentinel?: string;
  readonly expectedOutput?: FindingsReport;
}

const SEMANTIC_FIXTURES: readonly SemanticFixture[] = [
  {
    id: 'valid-empty-clean',
    category: 'valid',
    rawText: JSON.stringify(VALID_CLEAN),
    expectedOutput: VALID_CLEAN,
  },
  {
    id: 'valid-with-blocking-finding',
    category: 'valid',
    rawText: JSON.stringify(VALID_WITH_BLOCKING),
    expectedOutput: VALID_WITH_BLOCKING,
  },
  {
    id: 'valid-non-blocking-finding',
    category: 'valid',
    rawText: JSON.stringify(VALID_NON_BLOCKING),
    expectedOutput: VALID_NON_BLOCKING,
  },
  {
    id: 'count-higher-than-array',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_COUNT_TOO_HIGH',
    rawText: JSON.stringify({
      ...VALID_NON_BLOCKING,
      declaredCount: 2,
      summary: 'SEMANTIC_SENTINEL_COUNT_TOO_HIGH',
    }),
  },
  {
    id: 'count-lower-than-array',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_COUNT_TOO_LOW',
    rawText: JSON.stringify({
      ...VALID_NON_BLOCKING,
      declaredCount: 0,
      summary: 'SEMANTIC_SENTINEL_COUNT_TOO_LOW',
    }),
  },
  {
    id: 'count-negative-for-empty',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_NEGATIVE_COUNT',
    rawText: JSON.stringify({
      ...VALID_CLEAN,
      declaredCount: -1,
      summary: 'SEMANTIC_SENTINEL_NEGATIVE_COUNT',
    }),
  },
  {
    id: 'status-clean-with-findings',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_CLEAN_WITH_FINDINGS',
    rawText: JSON.stringify({
      ...VALID_NON_BLOCKING,
      status: 'clean',
      summary: 'SEMANTIC_SENTINEL_CLEAN_WITH_FINDINGS',
    }),
  },
  {
    id: 'status-findings-with-empty',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_FINDINGS_EMPTY',
    rawText: JSON.stringify({
      ...VALID_CLEAN,
      status: 'findings',
      summary: 'SEMANTIC_SENTINEL_FINDINGS_EMPTY',
    }),
  },
  {
    id: 'has-blocking-true-without-blocking',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_FALSE_BLOCKING_FLAG',
    rawText: JSON.stringify({
      ...VALID_NON_BLOCKING,
      hasBlocking: true,
      summary: 'SEMANTIC_SENTINEL_FALSE_BLOCKING_FLAG',
    }),
  },
  {
    id: 'has-blocking-false-with-blocking',
    category: 'semantic_invalid',
    sentinel: 'SEMANTIC_SENTINEL_MISSED_BLOCKING_FLAG',
    rawText: JSON.stringify({
      ...VALID_WITH_BLOCKING,
      hasBlocking: false,
      summary: 'SEMANTIC_SENTINEL_MISSED_BLOCKING_FLAG',
    }),
  },
  {
    id: 'shape-invalid-count-type',
    category: 'shape_invalid',
    sentinel: 'SHAPE_SENTINEL_STRING_COUNT',
    rawText: JSON.stringify({
      ...VALID_NON_BLOCKING,
      declaredCount: 'one',
      summary: 'SHAPE_SENTINEL_STRING_COUNT',
    }),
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
      readonly output: FindingsReport;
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

interface LocalHarness {
  readonly requests: ReceivedRequest[];
  readonly fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
  readonly authorize: ReturnType<typeof vi.fn<(signal: AbortSignal) => Promise<void>>>;
  readonly adapter: AnthropicProviderAdapter | OpenAIProviderAdapter;
}

function anthropicEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'msg_owned_semantic_test',
    type: 'message',
    role: 'assistant',
    model: ANTHROPIC_MODEL,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 4, output_tokens: 6 },
  };
}

function openaiEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'resp_owned_semantic_test',
    object: 'response',
    model: OPENAI_MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_owned_semantic_test',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 4, output_tokens: 6, total_tokens: 10 },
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

async function startLocalHarness(
  provider: ProviderName,
  queuedRawTexts: readonly string[],
): Promise<LocalHarness> {
  const expectedUrl = provider === 'anthropic' ? ANTHROPIC_URL : OPENAI_URL;
  const targetPath = provider === 'anthropic' ? '/v1/messages' : '/v1/responses';
  const requests: ReceivedRequest[] = [];
  const handlerErrors: unknown[] = [];
  let cursor = 0;

  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push({
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      });
      const rawText = queuedRawTexts[cursor];
      cursor += 1;
      if (rawText === undefined) {
        sendJson(response, { error: 'unexpected extra request' }, 500);
        return;
      }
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

  return { requests, fetch, authorize, adapter };
}

function buildRequest(
  provider: ProviderName,
  schema: z.ZodType<FindingsReport, unknown>,
): ProviderRequest<FindingsReport> {
  return {
    model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
    messages: [{ role: 'user', content: 'Synthetic semantic validation input.' }],
    maxOutputTokens: 256,
    structuredOutput: {
      name: 'findings_report',
      schema,
    },
  };
}

/**
 * Caller-side semantic validation boundary: send the representable wire schema
 * to the native adapter, then enforce local cross-field refinements before any
 * output is returned. Violations fail closed with a typed ProviderError and no
 * model text.
 */
async function invokeWithSemanticValidation(
  provider: ProviderName,
  adapter: AnthropicProviderAdapter | OpenAIProviderAdapter,
): Promise<ProviderResponse<FindingsReport> & { readonly output: FindingsReport }> {
  const response = await adapter.invoke(buildRequest(provider, wireFindingsReportSchema));
  if (response.output === undefined) {
    throw new ProviderError({ provider, kind: 'output_invalid' });
  }
  const semantic = semanticFindingsReportSchema.safeParse(response.output);
  if (!semantic.success) {
    throw new ProviderError({ provider, kind: 'output_invalid' });
  }
  return { ...response, output: semantic.data };
}

async function runSingleCall(
  provider: ProviderName,
  adapter: AnthropicProviderAdapter | OpenAIProviderAdapter,
  fixture: SemanticFixture,
): Promise<NormalizedOutcome> {
  try {
    const response = await invokeWithSemanticValidation(provider, adapter);
    return {
      ok: true,
      output: response.output,
      text: response.text,
      finishReason: response.finishReason,
      usage: response.usage,
    };
  } catch (error) {
    const surface = publicErrorSurface(error);
    return {
      ok: false,
      isProviderError: error instanceof ProviderError,
      kind: error instanceof ProviderError ? error.kind : undefined,
      statusCode: error instanceof ProviderError ? error.statusCode : undefined,
      rawTextLeaked: surface.includes(fixture.rawText),
      sentinelLeaked: fixture.sentinel !== undefined && surface.includes(fixture.sentinel),
    };
  }
}

function readTransportCounts(harness: LocalHarness): TransportCounts {
  return {
    fetchCalls: harness.fetch.mock.calls.length,
    serverRequests: harness.requests.length,
    authorizeCalls: harness.authorize.mock.calls.length,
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

describe('Structured-output semantic validation (offline loopback transports)', () => {
  it.each(SEMANTIC_FIXTURES)(
    'enforces local cross-field refinement and single-call parity for $id ($category)',
    async (fixture) => {
      if (fixture.category === 'semantic_invalid') {
        const parsed = JSON.parse(fixture.rawText) as unknown;
        expect(wireFindingsReportSchema.safeParse(parsed).success).toBe(true);
        expect(semanticFindingsReportSchema.safeParse(parsed).success).toBe(false);
      }

      const anthropicHarness = await startLocalHarness('anthropic', [fixture.rawText]);
      const anthropicOutcome = await runSingleCall('anthropic', anthropicHarness.adapter, fixture);
      const anthropicCounts = readTransportCounts(anthropicHarness);
      const anthropicSchema = extractSentSchema('anthropic', anthropicHarness.requests[0]);

      const openaiHarness = await startLocalHarness('openai', [fixture.rawText]);
      const openaiOutcome = await runSingleCall('openai', openaiHarness.adapter, fixture);
      const openaiCounts = readTransportCounts(openaiHarness);
      const openaiSchema = extractSentSchema('openai', openaiHarness.requests[0]);

      expect(anthropicSchema).toEqual(EXPECTED_JSON_SCHEMA);
      expect(openaiSchema).toEqual(EXPECTED_JSON_SCHEMA);

      expect(anthropicCounts).toEqual({
        fetchCalls: 1,
        serverRequests: 1,
        authorizeCalls: 1,
      });
      expect(openaiCounts).toEqual({
        fetchCalls: 1,
        serverRequests: 1,
        authorizeCalls: 1,
      });

      expect(anthropicOutcome).toEqual(openaiOutcome);

      if (fixture.category === 'valid') {
        expect(anthropicOutcome).toEqual({
          ok: true,
          output: fixture.expectedOutput,
          text: fixture.rawText,
          finishReason: 'stop',
          usage: { inputTokens: 4, outputTokens: 6 },
        });
      } else {
        expect(anthropicOutcome).toEqual({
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

  it.each(['anthropic', 'openai'] as const)(
    'fails closed on repeated invalid responses followed by a valid call on %s',
    async (provider) => {
      const sequence: readonly SemanticFixture[] = [
        SEMANTIC_FIXTURES.find((item) => item.id === 'count-higher-than-array')!,
        SEMANTIC_FIXTURES.find((item) => item.id === 'status-clean-with-findings')!,
        SEMANTIC_FIXTURES.find((item) => item.id === 'has-blocking-false-with-blocking')!,
        SEMANTIC_FIXTURES.find((item) => item.id === 'shape-invalid-count-type')!,
        SEMANTIC_FIXTURES.find((item) => item.id === 'valid-with-blocking-finding')!,
      ];

      const harness = await startLocalHarness(
        provider,
        sequence.map((item) => item.rawText),
      );

      const outcomes: NormalizedOutcome[] = [];
      for (const fixture of sequence) {
        outcomes.push(await runSingleCall(provider, harness.adapter, fixture));
      }

      expect(readTransportCounts(harness)).toEqual({
        fetchCalls: sequence.length,
        serverRequests: sequence.length,
        authorizeCalls: sequence.length,
      });

      for (const invalidOutcome of outcomes.slice(0, -1)) {
        expect(invalidOutcome).toEqual({
          ok: false,
          isProviderError: true,
          kind: 'output_invalid',
          statusCode: undefined,
          rawTextLeaked: false,
          sentinelLeaked: false,
        });
      }

      expect(outcomes.at(-1)).toEqual({
        ok: true,
        output: VALID_WITH_BLOCKING,
        text: JSON.stringify(VALID_WITH_BLOCKING),
        finishReason: 'stop',
        usage: { inputTokens: 4, outputTokens: 6 },
      });
    },
  );

  it.each(['anthropic', 'openai'] as const)(
    'rejects a refined schema passed directly to %s without calling admission, network, or callback',
    async (provider) => {
      const callback = vi.fn();
      const directRefinedSchema = createSemanticFindingsReportSchema(callback);
      const harness = await startLocalHarness(provider, [JSON.stringify(VALID_CLEAN)]);

      let caught: unknown;
      try {
        await harness.adapter.invoke(buildRequest(provider, directRefinedSchema));
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ProviderError);
      expect((caught as ProviderError).kind).toBe('invalid_request');
      expect((caught as ProviderError).statusCode).toBeUndefined();
      expect(callback).not.toHaveBeenCalled();
      expect(readTransportCounts(harness)).toEqual({
        fetchCalls: 0,
        serverRequests: 0,
        authorizeCalls: 0,
      });
    },
  );
});
