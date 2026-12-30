import { ProviderError, type ProviderRequest } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CompatibleInvokeAdapter } from '../src/compatible-invoke-adapter.js';
import {
  defineOpenAICompatibleProfile,
  type OpenAICompatibleProfileInput,
} from '../src/openai-compatible-codec.js';

const encoder = new TextEncoder();

const FAMILIES = ['vllm', 'sglang', 'ollama', 'llama.cpp', 'openrouter'] as const;
const OUTPUT_TOKEN_FIELDS = ['max_tokens', 'max_completion_tokens'] as const;
const STRUCTURED_MODES = ['none', 'json_object', 'json_schema'] as const;

type MatrixEntry = {
  readonly family: (typeof FAMILIES)[number];
  readonly outputTokenField: (typeof OUTPUT_TOKEN_FIELDS)[number];
  readonly structuredOutput: (typeof STRUCTURED_MODES)[number];
  readonly model: string;
  readonly responseModel: string;
  readonly neighborResponseModel: string;
  readonly budget: number;
};

const verdictSchema = z.object({
  decision: z.enum(['approve', 'revise']),
  score: z.number(),
});

type Verdict = z.infer<typeof verdictSchema>;

const EXPECTED_DRAFT7_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    decision: { type: 'string', enum: ['approve', 'revise'] },
    score: { type: 'number' },
  },
  required: ['decision', 'score'],
  additionalProperties: false,
};

const rawMatrix = FAMILIES.flatMap((family) =>
  OUTPUT_TOKEN_FIELDS.flatMap((outputTokenField) =>
    STRUCTURED_MODES.map((structuredOutput) => ({
      family,
      outputTokenField,
      structuredOutput,
      model: `synthetic-${family}-req`,
      responseModel: `synthetic-${family}-${outputTokenField}-${structuredOutput}-served`,
      budget: 48,
    })),
  ),
);

const MATRIX: readonly MatrixEntry[] = rawMatrix.map((entry, index) => ({
  ...entry,
  neighborResponseModel: rawMatrix[(index + 1) % rawMatrix.length]!.responseModel,
}));

function buildProfile(entry: MatrixEntry) {
  const input: OpenAICompatibleProfileInput = {
    family: entry.family,
    model: entry.model,
    responseModel: entry.responseModel,
    outputTokenField: entry.outputTokenField,
    structuredOutput: entry.structuredOutput,
  };
  return defineOpenAICompatibleProfile(input);
}

function makeRecordingExchange(responder: () => unknown) {
  const recordedBodies: string[] = [];
  const exchange = async (body: string, _signal: AbortSignal): Promise<Uint8Array> => {
    recordedBodies.push(body);
    return encoder.encode(JSON.stringify(responder()));
  };
  return { recordedBodies, exchange };
}

function makeCompletionResponse(params: {
  model: string;
  content: string;
  promptTokens: number;
  completionTokens: number;
  finishReason?: 'stop' | 'length';
}) {
  return {
    id: 'synthetic-matrix-completion',
    object: 'chat.completion',
    created: 1,
    model: params.model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: params.content },
        finish_reason: params.finishReason ?? 'stop',
      },
    ],
    usage: {
      prompt_tokens: params.promptTokens,
      completion_tokens: params.completionTokens,
      total_tokens: params.promptTokens + params.completionTokens,
    },
  };
}

function makePlainRequest(entry: MatrixEntry): ProviderRequest {
  return {
    model: entry.model,
    messages: [{ role: 'user', content: `synthetic prompt for ${entry.family}` }],
    maxOutputTokens: entry.budget,
  };
}

function makeStructuredRequest(entry: MatrixEntry): ProviderRequest<Verdict> {
  return {
    model: entry.model,
    messages: [{ role: 'user', content: `synthetic structured prompt for ${entry.family}` }],
    maxOutputTokens: entry.budget,
    structuredOutput: {
      name: 'review_verdict',
      schema: verdictSchema,
    },
  };
}

function assertTokenFieldExclusive(
  parsedBody: Record<string, unknown>,
  outputTokenField: (typeof OUTPUT_TOKEN_FIELDS)[number],
  expectedBudget: number,
) {
  const alternative = outputTokenField === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
  expect(parsedBody[outputTokenField]).toBe(expectedBudget);
  expect(parsedBody).not.toHaveProperty(alternative);
  expect(parsedBody['stream']).toBe(false);
  expect(parsedBody['n']).toBe(1);
}

function assertSanitizedOutputInvalid(error: unknown, forbidden: readonly string[]) {
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject({
    provider: 'openai-compatible',
    kind: 'output_invalid',
  });
  expect((error as ProviderError).statusCode).toBeUndefined();
  expect(error).not.toHaveProperty('cause');
  const providerError = error as ProviderError;
  expect(providerError.message).toBe('openai-compatible call failed: output_invalid');
  const serialized = JSON.stringify(providerError);
  for (const needle of forbidden) {
    expect(providerError.message).not.toContain(needle);
    expect(serialized).not.toContain(needle);
    expect(providerError.stack ?? '').not.toContain(needle);
  }
}

describe('CompatibleInvokeAdapter declared wire profile matrix', () => {
  it('covers all 30 synthetic permutations with unique declared response aliases', () => {
    expect(MATRIX).toHaveLength(
      FAMILIES.length * OUTPUT_TOKEN_FIELDS.length * STRUCTURED_MODES.length,
    );
    const aliases = new Set(MATRIX.map((entry) => entry.responseModel));
    expect(aliases.size).toBe(MATRIX.length);
    for (const entry of MATRIX) {
      expect(entry.neighborResponseModel).not.toBe(entry.responseModel);
    }
  });

  describe.each(MATRIX)('$family / $outputTokenField / $structuredOutput', (entry: MatrixEntry) => {
    it('encodes plain text requests with the declared token field and no response_format', async () => {
      const { recordedBodies, exchange } = makeRecordingExchange(() =>
        makeCompletionResponse({
          model: entry.responseModel,
          content: 'synthetic plain text',
          promptTokens: 12,
          completionTokens: 5,
        }),
      );
      const adapter = new CompatibleInvokeAdapter({
        profile: buildProfile(entry),
        exchange,
      });

      expect(Object.isFrozen(adapter.capabilities)).toBe(true);
      expect(adapter.capabilities).toEqual({
        streaming: false,
        structuredOutput: entry.structuredOutput !== 'none',
      });

      const response = await adapter.invoke(makePlainRequest(entry));
      expect(recordedBodies).toHaveLength(1);
      const parsedBody = JSON.parse(recordedBodies[0]!) as Record<string, unknown>;
      expect(parsedBody['model']).toBe(entry.model);
      assertTokenFieldExclusive(parsedBody, entry.outputTokenField, entry.budget);
      expect(parsedBody).not.toHaveProperty('response_format');

      expect(response).toEqual({
        provider: 'openai-compatible',
        model: entry.model,
        text: 'synthetic plain text',
        output: undefined,
        finishReason: 'stop',
        usage: { inputTokens: 12, outputTokens: 5 },
      });
    });

    if (entry.structuredOutput === 'none') {
      it('rejects structured requests before calling the recording exchange', async () => {
        const { recordedBodies, exchange } = makeRecordingExchange(() =>
          makeCompletionResponse({
            model: entry.responseModel,
            content: '{"decision":"approve","score":1}',
            promptTokens: 10,
            completionTokens: 4,
          }),
        );
        const adapter = new CompatibleInvokeAdapter({
          profile: buildProfile(entry),
          exchange,
        });

        await expect(adapter.invoke(makeStructuredRequest(entry))).rejects.toMatchObject({
          provider: 'openai-compatible',
          kind: 'invalid_request',
        });
        expect(recordedBodies).toHaveLength(0);
      });
    } else {
      it(`encodes structured requests using ${entry.structuredOutput} and validates the response`, async () => {
        const payload: Verdict = { decision: 'approve', score: 9 };
        const { recordedBodies, exchange } = makeRecordingExchange(() =>
          makeCompletionResponse({
            model: entry.responseModel,
            content: JSON.stringify(payload),
            promptTokens: 14,
            completionTokens: 8,
          }),
        );
        const adapter = new CompatibleInvokeAdapter({
          profile: buildProfile(entry),
          exchange,
        });

        const response = await adapter.invoke(makeStructuredRequest(entry));
        expect(recordedBodies).toHaveLength(1);
        const parsedBody = JSON.parse(recordedBodies[0]!) as Record<string, unknown>;
        expect(parsedBody['model']).toBe(entry.model);
        assertTokenFieldExclusive(parsedBody, entry.outputTokenField, entry.budget);

        if (entry.structuredOutput === 'json_object') {
          expect(parsedBody['response_format']).toEqual({ type: 'json_object' });
        } else {
          expect(parsedBody['response_format']).toEqual({
            type: 'json_schema',
            json_schema: {
              name: 'review_verdict',
              strict: false,
              schema: EXPECTED_DRAFT7_SCHEMA,
            },
          });
        }

        expect(response).toEqual({
          provider: 'openai-compatible',
          model: entry.model,
          text: JSON.stringify(payload),
          output: payload,
          finishReason: 'stop',
          usage: { inputTokens: 14, outputTokens: 8 },
        });
      });
    }

    it('rejects streaming requests before calling the recording exchange', async () => {
      const { recordedBodies, exchange } = makeRecordingExchange(() =>
        makeCompletionResponse({
          model: entry.responseModel,
          content: 'unused',
          promptTokens: 1,
          completionTokens: 1,
        }),
      );
      const adapter = new CompatibleInvokeAdapter({
        profile: buildProfile(entry),
        exchange,
      });

      const stream = adapter.stream(makePlainRequest(entry));
      await expect(async () => {
        for await (const _event of stream) {
          void _event;
        }
      }).rejects.toMatchObject({
        provider: 'openai-compatible',
        kind: 'invalid_request',
      });
      expect(recordedBodies).toHaveLength(0);
    });

    it('rejects a neighboring profile model alias without leaking response content', async () => {
      const sentinel = `sentinel-alias-${entry.family}-${entry.outputTokenField}-${entry.structuredOutput}`;
      const { recordedBodies, exchange } = makeRecordingExchange(() =>
        makeCompletionResponse({
          model: entry.neighborResponseModel,
          content: sentinel,
          promptTokens: 10,
          completionTokens: 4,
        }),
      );
      const adapter = new CompatibleInvokeAdapter({
        profile: buildProfile(entry),
        exchange,
      });

      try {
        await adapter.invoke(makePlainRequest(entry));
        expect.fail('Expected output_invalid for mismatched neighboring model alias');
      } catch (error) {
        assertSanitizedOutputInvalid(error, [sentinel, entry.neighborResponseModel]);
      }
      expect(recordedBodies).toHaveLength(1);
    });

    it('rejects a response over the requested token allowance without leaking response content', async () => {
      const sentinel = `sentinel-over-budget-${entry.family}-${entry.outputTokenField}-${entry.structuredOutput}`;
      const { recordedBodies, exchange } = makeRecordingExchange(() =>
        makeCompletionResponse({
          model: entry.responseModel,
          content: sentinel,
          promptTokens: 10,
          completionTokens: entry.budget + 1,
        }),
      );
      const adapter = new CompatibleInvokeAdapter({
        profile: buildProfile(entry),
        exchange,
      });

      try {
        await adapter.invoke(makePlainRequest(entry));
        expect.fail('Expected output_invalid for response over token allowance');
      } catch (error) {
        assertSanitizedOutputInvalid(error, [sentinel]);
      }
      expect(recordedBodies).toHaveLength(1);
    });
  });
});
