import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ProviderError, type ProviderRequest } from '@ctr/core';
import { AnthropicProviderAdapter, OpenAIProviderAdapter } from '../src/index.js';

// Test-only loopback harness exercising the native Anthropic and OpenAI
// structured-output invocation paths for a draft-7 discriminated union with
// strict branches, with no provider credentials or external requests.
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_KEY = 'synthetic-commercial-api-key-for-owned-variant-tests';
const ANTHROPIC_MODEL = 'claude-sonnet-4-6';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OPENAI_KEY = 'synthetic-owned-commercial-key';
const OPENAI_MODEL = 'synthetic-owned-model';

const nativeFetch = globalThis.fetch;
const disposers: Array<() => Promise<void>> = [];

const reviewFindingSchema = z.strictObject({
  id: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(['low', 'medium', 'high']),
  message: z.string().min(1),
});

const acceptedReviewSchema = z.strictObject({
  status: z.literal('accepted'),
  summary: z.string().min(1),
  checkedFiles: z.number().int().nonnegative(),
});

const changesRequiredReviewSchema = z.strictObject({
  status: z.literal('changes_required'),
  summary: z.string().min(1),
  findings: z.array(reviewFindingSchema).min(1),
});

const discriminatedReviewResultSchema = z.discriminatedUnion('status', [
  acceptedReviewSchema,
  changesRequiredReviewSchema,
]);

type DiscriminatedReviewResult = z.infer<typeof discriminatedReviewResultSchema>;

const EXPECTED_JSON_SCHEMA = z.toJSONSchema(discriminatedReviewResultSchema, {
  target: 'draft-7',
  io: 'output',
  cycles: 'throw',
  unrepresentable: 'throw',
});

const VALID_ACCEPTED: DiscriminatedReviewResult = {
  status: 'accepted',
  summary: 'All checked files satisfy the review contract.',
  checkedFiles: 4,
};

const VALID_CHANGES_REQUIRED: DiscriminatedReviewResult = {
  status: 'changes_required',
  summary: 'Two findings require fixes before approval.',
  findings: [
    {
      id: 'finding-1',
      file: 'src/guard.ts',
      line: 18,
      severity: 'high',
      message: 'Validate input shape before parsing.',
    },
    {
      id: 'finding-2',
      file: 'src/error.ts',
      line: 42,
      severity: 'low',
      message: 'Use a sanitized diagnostic message.',
    },
  ],
};

type FixtureCategory =
  | 'valid_variant'
  | 'unknown_tag'
  | 'cross_branch_field'
  | 'extra_strict_field'
  | 'incomplete_finding'
  | 'mixed_variant'
  | 'missing_tag';

interface VariantFixture {
  readonly id: string;
  readonly category: FixtureCategory;
  readonly rawText: string;
  readonly sentinel?: string;
  readonly expectedOutput?: DiscriminatedReviewResult;
}

const VARIANT_FIXTURES: readonly VariantFixture[] = [
  {
    id: 'valid-accepted',
    category: 'valid_variant',
    rawText: JSON.stringify(VALID_ACCEPTED),
    expectedOutput: VALID_ACCEPTED,
  },
  {
    id: 'valid-changes-required',
    category: 'valid_variant',
    rawText: JSON.stringify(VALID_CHANGES_REQUIRED),
    expectedOutput: VALID_CHANGES_REQUIRED,
  },
  {
    id: 'unknown-discriminator-tag',
    category: 'unknown_tag',
    sentinel: 'RAW_SENTINEL_UNKNOWN_TAG',
    rawText: JSON.stringify({
      status: 'deferred',
      summary: 'RAW_SENTINEL_UNKNOWN_TAG',
      checkedFiles: 1,
    }),
  },
  {
    id: 'accepted-with-findings-field',
    category: 'cross_branch_field',
    sentinel: 'RAW_SENTINEL_ACCEPTED_WITH_FINDINGS',
    rawText: JSON.stringify({
      ...VALID_ACCEPTED,
      findings: [
        {
          id: 'finding-x',
          file: 'src/index.ts',
          line: 1,
          severity: 'low',
          message: 'RAW_SENTINEL_ACCEPTED_WITH_FINDINGS',
        },
      ],
    }),
  },
  {
    id: 'changes-required-with-checked-files-field',
    category: 'cross_branch_field',
    sentinel: 'RAW_SENTINEL_CHANGES_WITH_CHECKED_FILES',
    rawText: JSON.stringify({
      ...VALID_CHANGES_REQUIRED,
      summary: 'RAW_SENTINEL_CHANGES_WITH_CHECKED_FILES',
      checkedFiles: 3,
    }),
  },
  {
    id: 'accepted-with-unknown-extra-field',
    category: 'extra_strict_field',
    sentinel: 'RAW_SENTINEL_ACCEPTED_EXTRA_FIELD',
    rawText: JSON.stringify({
      ...VALID_ACCEPTED,
      unexpectedNote: 'RAW_SENTINEL_ACCEPTED_EXTRA_FIELD',
    }),
  },
  {
    id: 'finding-with-unknown-extra-field',
    category: 'extra_strict_field',
    sentinel: 'RAW_SENTINEL_FINDING_EXTRA_FIELD',
    rawText: JSON.stringify({
      ...VALID_CHANGES_REQUIRED,
      findings: [
        {
          ...VALID_CHANGES_REQUIRED.findings[0],
          extraDetail: 'RAW_SENTINEL_FINDING_EXTRA_FIELD',
        },
      ],
    }),
  },
  {
    id: 'changes-required-empty-findings',
    category: 'incomplete_finding',
    sentinel: 'RAW_SENTINEL_EMPTY_FINDINGS',
    rawText: JSON.stringify({
      status: 'changes_required',
      summary: 'RAW_SENTINEL_EMPTY_FINDINGS',
      findings: [],
    }),
  },
  {
    id: 'changes-required-finding-missing-line',
    category: 'incomplete_finding',
    sentinel: 'RAW_SENTINEL_FINDING_MISSING_LINE',
    rawText: JSON.stringify({
      status: 'changes_required',
      summary: 'Missing required line number.',
      findings: [
        {
          id: 'finding-missing-line',
          file: 'src/parser.ts',
          severity: 'medium',
          message: 'RAW_SENTINEL_FINDING_MISSING_LINE',
        },
      ],
    }),
  },
  {
    id: 'changes-required-finding-missing-severity',
    category: 'incomplete_finding',
    sentinel: 'RAW_SENTINEL_FINDING_MISSING_SEVERITY',
    rawText: JSON.stringify({
      status: 'changes_required',
      summary: 'Missing required severity level.',
      findings: [
        {
          id: 'finding-missing-severity',
          file: 'src/parser.ts',
          line: 12,
          message: 'RAW_SENTINEL_FINDING_MISSING_SEVERITY',
        },
      ],
    }),
  },
  {
    id: 'changes-required-finding-invalid-line',
    category: 'incomplete_finding',
    sentinel: 'RAW_SENTINEL_FINDING_INVALID_LINE',
    rawText: JSON.stringify({
      status: 'changes_required',
      summary: 'Invalid non-positive line number.',
      findings: [
        {
          id: 'finding-invalid-line',
          file: 'src/parser.ts',
          line: 0,
          severity: 'high',
          message: 'RAW_SENTINEL_FINDING_INVALID_LINE',
        },
      ],
    }),
  },
  {
    id: 'mixed-accepted-with-only-findings',
    category: 'mixed_variant',
    sentinel: 'RAW_SENTINEL_MIXED_ACCEPTED',
    rawText: JSON.stringify({
      status: 'accepted',
      summary: 'RAW_SENTINEL_MIXED_ACCEPTED',
      findings: VALID_CHANGES_REQUIRED.findings,
    }),
  },
  {
    id: 'mixed-changes-required-with-only-checked-files',
    category: 'mixed_variant',
    sentinel: 'RAW_SENTINEL_MIXED_CHANGES_REQUIRED',
    rawText: JSON.stringify({
      status: 'changes_required',
      summary: 'RAW_SENTINEL_MIXED_CHANGES_REQUIRED',
      checkedFiles: 2,
    }),
  },
  {
    id: 'missing-discriminator-tag',
    category: 'missing_tag',
    sentinel: 'RAW_SENTINEL_MISSING_TAG',
    rawText: JSON.stringify({
      summary: 'RAW_SENTINEL_MISSING_TAG',
      checkedFiles: 2,
      findings: VALID_CHANGES_REQUIRED.findings,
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

interface AdapterRejection {
  readonly provider: ProviderName;
  readonly isProviderError: boolean;
  readonly kind: string | undefined;
  readonly statusCode: number | undefined;
  readonly rawTextLeaked: boolean;
  readonly sentinelLeaked: boolean;
  readonly transport: TransportCounts;
}

function anthropicEnvelope(text: string): Record<string, unknown> {
  return {
    id: 'msg_owned_variant_test',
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
    id: 'resp_owned_variant_test',
    object: 'response',
    model: OPENAI_MODEL,
    status: 'completed',
    error: null,
    incomplete_details: null,
    output: [
      {
        id: 'msg_owned_variant_test',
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

function publicErrorSurface(error: unknown): string {
  const parts: string[] = [String(error)];
  if (error instanceof Error) {
    parts.push(error.name, error.message);
    if (error.stack) parts.push(error.stack);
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
  fixture: VariantFixture,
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

async function runNativeAdapter(
  provider: ProviderName,
  fixture: VariantFixture,
): Promise<AdapterRejection> {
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

  const request: ProviderRequest<DiscriminatedReviewResult> = {
    model: provider === 'anthropic' ? ANTHROPIC_MODEL : OPENAI_MODEL,
    messages: [{ role: 'user', content: 'Synthetic discriminated review result input.' }],
    maxOutputTokens: 256,
    structuredOutput: {
      name: 'discriminated_review_result',
      schema: discriminatedReviewResultSchema,
    },
  };

  try {
    await adapter.invoke(request);
    throw new Error('Expected native adapter to reject unsupported discriminated-union schema');
  } catch (error) {
    if (!(error instanceof ProviderError)) {
      throw error;
    }
    const surface = publicErrorSurface(error);
    return {
      provider,
      isProviderError: true,
      kind: error.kind,
      statusCode: error.statusCode,
      rawTextLeaked: surface.includes(fixture.rawText),
      sentinelLeaked: fixture.sentinel !== undefined && surface.includes(fixture.sentinel),
      transport: {
        fetchCalls: transport.fetch.mock.calls.length,
        serverRequests: transport.requests.length,
        authorizeCalls: authorize.mock.calls.length,
      },
    };
  }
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

describe('Structured discriminated-variant conformance (offline loopback transports)', () => {
  it('generates a draft-7 oneOf JSON Schema with strict branches and nested findings', () => {
    const schema = EXPECTED_JSON_SCHEMA as {
      $schema?: string;
      type?: string;
      oneOf?: Array<{
        type?: string;
        additionalProperties?: boolean;
        properties?: Record<string, unknown>;
      }>;
    };

    expect(schema.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(schema.type).toBeUndefined();
    expect(schema.oneOf).toHaveLength(2);
    for (const branch of schema.oneOf ?? []) {
      expect(branch.type).toBe('object');
      expect(branch.additionalProperties).toBe(false);
    }

    const changesBranch = schema.oneOf?.find(
      (branch) => branch.properties && 'findings' in branch.properties,
    );
    const findingsProperty = changesBranch?.properties?.['findings'] as
      { items?: { additionalProperties?: boolean }; minItems?: number } | undefined;
    expect(findingsProperty?.minItems).toBe(1);
    expect(findingsProperty?.items?.additionalProperties).toBe(false);
  });

  it.each(VARIANT_FIXTURES)(
    'validates or rejects $id ($category) against the strict discriminated union schema',
    (fixture) => {
      const parsed = discriminatedReviewResultSchema.safeParse(
        JSON.parse(fixture.rawText) as unknown,
      );

      if (fixture.category === 'valid_variant') {
        expect(parsed.success).toBe(true);
        if (parsed.success && fixture.expectedOutput) {
          expect(parsed.data).toEqual(fixture.expectedOutput);
          if (parsed.data.status === 'accepted') {
            expect(parsed.data.checkedFiles).toBe(
              fixture.expectedOutput.status === 'accepted'
                ? fixture.expectedOutput.checkedFiles
                : -1,
            );
          } else {
            expect(parsed.data.findings).toHaveLength(
              fixture.expectedOutput.status === 'changes_required'
                ? fixture.expectedOutput.findings.length
                : -1,
            );
          }
        }
      } else {
        expect(parsed.success).toBe(false);
      }
    },
  );

  it.each(VARIANT_FIXTURES)(
    'fails closed before transport in native adapters for $id ($category)',
    async (fixture) => {
      const anthropic = await runNativeAdapter('anthropic', fixture);
      const openai = await runNativeAdapter('openai', fixture);

      expect(anthropic).toEqual({
        provider: 'anthropic',
        isProviderError: true,
        kind: 'invalid_request',
        statusCode: undefined,
        rawTextLeaked: false,
        sentinelLeaked: false,
        transport: {
          fetchCalls: 0,
          serverRequests: 0,
          authorizeCalls: 0,
        },
      });
      expect(openai).toEqual({
        provider: 'openai',
        isProviderError: true,
        kind: 'invalid_request',
        statusCode: undefined,
        rawTextLeaked: false,
        sentinelLeaked: false,
        transport: {
          fetchCalls: 0,
          serverRequests: 0,
          authorizeCalls: 0,
        },
      });
    },
  );
});
