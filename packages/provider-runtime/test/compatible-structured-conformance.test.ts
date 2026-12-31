import { ProviderError, type ProviderRequest } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CompatibleInvokeAdapter } from '../src/compatible-invoke-adapter.js';
import { defineOpenAICompatibleProfile } from '../src/openai-compatible-codec.js';

const REQUEST_MODEL = 'synthetic-request-model';
const RESPONSE_ALIAS = 'synthetic-response-alias';
const SENTINEL = 'PRODUCER_TEXT_MUST_NOT_ESCAPE';
const encoder = new TextEncoder();

const verdictSchema = z.object({
  decision: z.enum(['approve', 'block']),
  summary: z.object({
    rationale: z.string(),
    metadata: z.object({ reviewer: z.string(), verified: z.boolean() }),
  }),
  checks: z.array(z.object({ name: z.string(), passed: z.boolean(), score: z.number() })),
});
type ReviewVerdict = z.infer<typeof verdictSchema>;

const validVerdict = {
  decision: 'approve' as const,
  summary: {
    rationale: 'Synthetic nested output passed validation.',
    metadata: { reviewer: 'offline-fixture', verified: true },
  },
  checks: [{ name: 'contract', passed: true, score: 1 }],
};

const responseBytes = (content: string | null, overrides: Record<string, unknown> = {}) =>
  encoder.encode(
    JSON.stringify({
      id: 'synthetic-completion',
      object: 'chat.completion',
      created: 1,
      model: RESPONSE_ALIAS,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
      ...overrides,
    }),
  );

const profiles = [
  {
    id: 'json_object with max_tokens',
    structuredOutput: 'json_object',
    outputTokenField: 'max_tokens',
  },
  {
    id: 'json_schema with max_completion_tokens',
    structuredOutput: 'json_schema',
    outputTokenField: 'max_completion_tokens',
  },
] as const;

const fixtures = [
  {
    id: 'malformed JSON',
    content: `{"decision":"approve","rationale":"${SENTINEL}"`,
    error: 'output_invalid',
  },
  {
    id: 'incorrect nested types',
    content: JSON.stringify({
      ...validVerdict,
      summary: {
        ...validVerdict.summary,
        rationale: SENTINEL,
        metadata: { reviewer: 'offline-fixture', verified: 'true' },
      },
    }),
    error: 'output_invalid',
  },
  {
    id: 'refusal',
    content: null,
    refusal: SENTINEL,
    error: 'content_filtered',
  },
] as const;

const request: ProviderRequest<ReviewVerdict> = {
  model: REQUEST_MODEL,
  messages: [{ role: 'user', content: 'Return the owned synthetic verdict.' }],
  maxOutputTokens: 32,
  structuredOutput: { name: 'review_verdict', schema: verdictSchema },
};

describe('CompatibleInvokeAdapter structured conformance', () => {
  it.each(profiles)('validates the shared nested verdict with $id', async (profileInput) => {
    let exchanges = 0;
    let requestBody: Record<string, unknown> | undefined;
    const profile = defineOpenAICompatibleProfile({
      family: 'vllm',
      model: REQUEST_MODEL,
      responseModel: RESPONSE_ALIAS,
      structuredOutput: profileInput.structuredOutput,
      outputTokenField: profileInput.outputTokenField,
    });
    const adapter = new CompatibleInvokeAdapter({
      profile,
      exchange: async (body) => {
        exchanges += 1;
        requestBody = JSON.parse(body) as Record<string, unknown>;
        return responseBytes(JSON.stringify(validVerdict));
      },
    });

    const result = await adapter.invoke(request);

    expect(result.model).toBe(REQUEST_MODEL);
    expect(result.output).toEqual(validVerdict);
    expect(requestBody?.model).toBe(REQUEST_MODEL);
    expect(requestBody?.[profileInput.outputTokenField]).toBe(32);
    expect(requestBody?.response_format).toMatchObject(
      profileInput.structuredOutput === 'json_object'
        ? { type: 'json_object' }
        : { type: 'json_schema', json_schema: { name: 'review_verdict' } },
    );
    expect(exchanges).toBe(1);
  });

  it.each(profiles)('rejects invalid fixtures once with $id', async (profileInput) => {
    const observed: Array<{ fixture: string; outcome: unknown; exchanges: number }> = [];

    for (const fixture of fixtures) {
      let exchanges = 0;
      const profile = defineOpenAICompatibleProfile({
        family: 'ollama',
        model: REQUEST_MODEL,
        responseModel: RESPONSE_ALIAS,
        structuredOutput: profileInput.structuredOutput,
        outputTokenField: profileInput.outputTokenField,
      });
      const adapter = new CompatibleInvokeAdapter({
        profile,
        exchange: async () => {
          exchanges += 1;
          return responseBytes(fixture.content, {
            ...(!('refusal' in fixture)
              ? {}
              : {
                  choices: [
                    {
                      index: 0,
                      message: { role: 'assistant', content: null, refusal: fixture.refusal },
                      finish_reason: 'stop',
                    },
                  ],
                }),
          });
        },
      });

      let outcome: unknown;
      try {
        await adapter.invoke(request);
        outcome = 'unexpected success';
      } catch (error) {
        expect(error).toBeInstanceOf(ProviderError);
        expect(error).toMatchObject({ provider: 'openai-compatible', kind: fixture.error });
        expect((error as Error).message).toBe(`openai-compatible call failed: ${fixture.error}`);
        expect(JSON.stringify(error)).not.toContain(SENTINEL);
        expect((error as Error).stack).not.toContain(SENTINEL);
        outcome = { kind: (error as ProviderError).kind };
      }
      observed.push({ fixture: fixture.id, outcome, exchanges });
    }

    expect(observed.map(({ fixture, outcome }) => ({ fixture, outcome }))).toEqual([
      { fixture: 'malformed JSON', outcome: { kind: 'output_invalid' } },
      { fixture: 'incorrect nested types', outcome: { kind: 'output_invalid' } },
      { fixture: 'refusal', outcome: { kind: 'content_filtered' } },
    ]);
    expect(observed.map(({ exchanges }) => exchanges)).toEqual([1, 1, 1]);
  });

  it('returns equivalent normalized output across both explicit profiles', async () => {
    const results = await Promise.all(
      profiles.map(async (profileInput) => {
        let exchanges = 0;
        const adapter = new CompatibleInvokeAdapter({
          profile: defineOpenAICompatibleProfile({
            family: 'sglang',
            model: REQUEST_MODEL,
            responseModel: RESPONSE_ALIAS,
            structuredOutput: profileInput.structuredOutput,
            outputTokenField: profileInput.outputTokenField,
          }),
          exchange: async () => {
            exchanges += 1;
            return responseBytes(JSON.stringify(validVerdict));
          },
        });
        const { output, text, finishReason, usage, model } = await adapter.invoke(request);
        return { output, text, finishReason, usage, model, exchanges };
      }),
    );

    expect(results[0]).toEqual(results[1]);
    expect(results[0]?.exchanges).toBe(1);
    expect(results[0]?.model).toBe(REQUEST_MODEL);
  });
});
