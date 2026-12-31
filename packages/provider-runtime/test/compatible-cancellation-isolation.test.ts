import { ProviderError, type ProviderRequest } from '@ctr/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { CompatibleInvokeAdapter } from '../src/compatible-invoke-adapter.js';
import {
  defineOpenAICompatibleProfile,
  type OpenAICompatibleProfileInput,
} from '../src/openai-compatible-codec.js';

const encoder = new TextEncoder();
const REQUEST_MODEL = 'synthetic-request-model';
const RESPONSE_ALIAS = 'synthetic-response-alias';
const SENTINEL = 'ABANDONED_PAYLOAD_SENTINEL_DO_NOT_SURFACE';

const alphaSchema = z.object({
  kind: z.literal('alpha'),
  count: z.number(),
  note: z.string(),
});
const betaSchema = z.object({
  kind: z.literal('beta'),
  label: z.string(),
  enabled: z.boolean(),
});

const baseProfile: OpenAICompatibleProfileInput = {
  family: 'vllm',
  model: REQUEST_MODEL,
  responseModel: RESPONSE_ALIAS,
  outputTokenField: 'max_tokens',
  structuredOutput: 'json_schema',
};

const makeProfile = (overrides: Partial<OpenAICompatibleProfileInput> = {}) =>
  defineOpenAICompatibleProfile({ ...baseProfile, ...overrides });

const makeStructuredRequest = <T>(
  name: string,
  schema: z.ZodType<T>,
  maxOutputTokens: number,
  content: string,
): ProviderRequest<T> => ({
  model: REQUEST_MODEL,
  messages: [{ role: 'user', content }],
  maxOutputTokens,
  structuredOutput: { name, schema },
});

const jsonBytes = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));

const makeResponseBytes = (
  content: string,
  usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
): Uint8Array =>
  jsonBytes({
    id: 'synthetic-completion',
    object: 'chat.completion',
    created: 1,
    model: RESPONSE_ALIAS,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage,
  });

const alphaPayload = { kind: 'alpha' as const, count: 7, note: SENTINEL };
const betaPayload = { kind: 'beta' as const, label: 'sibling-ok', enabled: true };
const betaUsage = { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10 };

const lateReleases = ['valid', 'invalid', 'rejected'] as const;
type LateReleaseKind = (typeof lateReleases)[number];

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface CapturedCall {
  body: Record<string, unknown>;
  signal: AbortSignal;
  gate: Deferred<Uint8Array>;
}

function createHarness(timeoutMs?: number) {
  const calls = new Map<string, CapturedCall>();
  const callOrder: string[] = [];
  const adapter = new CompatibleInvokeAdapter({
    profile: makeProfile(),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    exchange: async (rawBody, signal) => {
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      const responseFormat = body['response_format'] as
        { json_schema?: { name?: string } } | undefined;
      const schemaName = responseFormat?.json_schema?.name ?? `unknown_${callOrder.length}`;
      const gate = deferred<Uint8Array>();
      calls.set(schemaName, { body, signal, gate });
      callOrder.push(schemaName);
      return gate.promise;
    },
  });
  return { adapter, calls, callOrder };
}

function releaseAbandoned(gate: Deferred<Uint8Array>, kind: LateReleaseKind): void {
  if (kind === 'valid') {
    gate.resolve(
      makeResponseBytes(JSON.stringify(alphaPayload), {
        prompt_tokens: 3,
        completion_tokens: 2,
        total_tokens: 5,
      }),
    );
    return;
  }
  if (kind === 'invalid') {
    gate.resolve(makeResponseBytes(`{"kind":"alpha","note":"${SENTINEL}"`));
    return;
  }
  gate.reject(new Error(`late abandoned exchange error: ${SENTINEL}`));
}

function expectSanitizedError(error: unknown, kind: 'cancelled' | 'timeout' | 'output_invalid') {
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).toMatchObject({ provider: 'openai-compatible', kind });
  expect((error as Error).message).toBe(`openai-compatible call failed: ${kind}`);
  expect(JSON.stringify(error)).not.toContain(SENTINEL);
  expect((error as Error).stack).not.toContain(SENTINEL);
  expect(error).not.toHaveProperty('cause');
}

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await Promise.resolve();
  await Promise.resolve();
  return settled;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('CompatibleInvokeAdapter cancellation isolation', () => {
  it.each(lateReleases)(
    'isolates a cancelled structured request from its concurrent sibling (late %s release)',
    async (lateKind) => {
      const { adapter, calls } = createHarness();
      const controllerA = new AbortController();
      const controllerB = new AbortController();
      const trackedA: Promise<unknown>[] = [];
      const trackedB: Promise<unknown>[] = [];

      const callA = adapter.invoke(
        makeStructuredRequest('schema_alpha', alphaSchema, 17, 'alpha prompt'),
        {
          signal: controllerA.signal,
          trackCompletion: (work) => trackedA.push(work),
        },
      );
      const callB = adapter.invoke(
        makeStructuredRequest('schema_beta', betaSchema, 41, 'beta prompt'),
        {
          signal: controllerB.signal,
          trackCompletion: (work) => trackedB.push(work),
        },
      );

      const capturedA = calls.get('schema_alpha')!;
      const capturedB = calls.get('schema_beta')!;
      expect(capturedA).toBeDefined();
      expect(capturedB).toBeDefined();
      expect(capturedA.body['max_tokens']).toBe(17);
      expect(capturedB.body['max_tokens']).toBe(41);
      expect(capturedA.signal.aborted).toBe(false);
      expect(capturedB.signal.aborted).toBe(false);
      expect(trackedA).toHaveLength(1);
      expect(trackedB).toHaveLength(1);

      controllerA.abort();
      try {
        await callA;
        expect.fail('Expected cancelled error for callA');
      } catch (error) {
        expectSanitizedError(error, 'cancelled');
      }

      expect(capturedA.signal.aborted).toBe(true);
      expect(capturedB.signal.aborted).toBe(false);
      expect(await isSettled(trackedA[0]!)).toBe(false);

      capturedB.gate.resolve(makeResponseBytes(JSON.stringify(betaPayload), betaUsage));
      const resultB = await callB;
      expect(resultB).toEqual({
        provider: 'openai-compatible',
        model: REQUEST_MODEL,
        text: JSON.stringify(betaPayload),
        output: betaPayload,
        finishReason: 'stop',
        usage: { inputTokens: 6, outputTokens: 4 },
      });
      expect(JSON.stringify(resultB)).not.toContain(SENTINEL);
      await expect(trackedB[0]).resolves.toBeUndefined();

      // Abandoned work stays observable until the cancelled exchange itself settles.
      expect(await isSettled(trackedA[0]!)).toBe(false);

      releaseAbandoned(capturedA.gate, lateKind);
      await expect(trackedA[0]).resolves.toBeUndefined();

      // Same adapter remains usable after cancellation and late settlement.
      const trackedC: Promise<unknown>[] = [];
      const callC = adapter.invoke(
        makeStructuredRequest('schema_alpha_followup', alphaSchema, 23, 'followup prompt'),
        { trackCompletion: (work) => trackedC.push(work) },
      );
      const capturedC = calls.get('schema_alpha_followup')!;
      expect(capturedC.body['max_tokens']).toBe(23);
      expect(capturedC.signal.aborted).toBe(false);
      const followupPayload = { kind: 'alpha' as const, count: 9, note: 'reused-ok' };
      capturedC.gate.resolve(makeResponseBytes(JSON.stringify(followupPayload)));
      const resultC = await callC;
      expect(resultC.output).toEqual(followupPayload);
      expect(JSON.stringify(resultC)).not.toContain(SENTINEL);
      await expect(trackedC[0]).resolves.toBeUndefined();
    },
  );

  it('rejects a sibling payload shaped for the cancelled schema without surfacing it', async () => {
    const { adapter, calls } = createHarness();
    const controllerA = new AbortController();
    const trackedA: Promise<unknown>[] = [];
    const trackedB: Promise<unknown>[] = [];

    const callA = adapter.invoke(
      makeStructuredRequest('schema_alpha', alphaSchema, 17, 'alpha prompt'),
      {
        signal: controllerA.signal,
        trackCompletion: (work) => trackedA.push(work),
      },
    );
    const callB = adapter.invoke(
      makeStructuredRequest('schema_beta', betaSchema, 41, 'beta prompt'),
      { trackCompletion: (work) => trackedB.push(work) },
    );

    const capturedA = calls.get('schema_alpha')!;
    const capturedB = calls.get('schema_beta')!;

    controllerA.abort();
    await expect(callA).rejects.toMatchObject({ provider: 'openai-compatible', kind: 'cancelled' });

    // Responding on sibling B with schema A's valid JSON must fail B's own decoder.
    capturedB.gate.resolve(makeResponseBytes(JSON.stringify(alphaPayload)));
    try {
      await callB;
      expect.fail('Expected output_invalid when sibling receives cancelled schema payload');
    } catch (error) {
      expectSanitizedError(error, 'output_invalid');
    }
    await expect(trackedB[0]).resolves.toBeUndefined();

    expect(await isSettled(trackedA[0]!)).toBe(false);
    releaseAbandoned(capturedA.gate, 'valid');
    await expect(trackedA[0]).resolves.toBeUndefined();
  });

  it('does not dispatch a pre-cancelled invocation or disrupt an active sibling', async () => {
    const { adapter, calls, callOrder } = createHarness();
    const trackedA: Promise<unknown>[] = [];
    const callA = adapter.invoke(
      makeStructuredRequest('schema_alpha', alphaSchema, 19, 'alpha prompt'),
      { trackCompletion: (work) => trackedA.push(work) },
    );

    const aborted = new AbortController();
    aborted.abort();
    const trackedB: Promise<unknown>[] = [];
    await expect(
      adapter.invoke(makeStructuredRequest('schema_beta', betaSchema, 31, 'beta prompt'), {
        signal: aborted.signal,
        trackCompletion: (work) => trackedB.push(work),
      }),
    ).rejects.toMatchObject({ provider: 'openai-compatible', kind: 'cancelled' });

    expect(callOrder).toEqual(['schema_alpha']);
    expect(trackedB).toHaveLength(0);

    const cleanAlpha = { kind: 'alpha' as const, count: 3, note: 'active-ok' };
    calls.get('schema_alpha')!.gate.resolve(makeResponseBytes(JSON.stringify(cleanAlpha)));
    const resultA = await callA;
    expect(resultA.output).toEqual(cleanAlpha);
    await expect(trackedA[0]).resolves.toBeUndefined();
  });

  it.each(lateReleases)(
    'isolates a timed-out structured request via fake timers (late %s release)',
    async (lateKind) => {
      vi.useFakeTimers();
      const { adapter, calls } = createHarness(100);
      const trackedA: Promise<unknown>[] = [];
      const trackedB: Promise<unknown>[] = [];

      const callA = adapter.invoke(
        makeStructuredRequest('schema_alpha', alphaSchema, 17, 'alpha prompt'),
        { trackCompletion: (work) => trackedA.push(work) },
      );

      // Start the sibling partway through callA's deadline so only callA expires first.
      await vi.advanceTimersByTimeAsync(50);

      const callB = adapter.invoke(
        makeStructuredRequest('schema_beta', betaSchema, 41, 'beta prompt'),
        { trackCompletion: (work) => trackedB.push(work) },
      );

      const capturedA = calls.get('schema_alpha')!;
      const capturedB = calls.get('schema_beta')!;
      expect(capturedA.body['max_tokens']).toBe(17);
      expect(capturedB.body['max_tokens']).toBe(41);

      const callAResult = callA.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );

      await vi.advanceTimersByTimeAsync(50);

      const outcomeA = await callAResult;
      expect(outcomeA.ok).toBe(false);
      if (!outcomeA.ok) {
        expectSanitizedError(outcomeA.error, 'timeout');
      }

      expect(capturedA.signal.aborted).toBe(true);
      expect(capturedB.signal.aborted).toBe(false);
      expect(trackedA).toHaveLength(1);
      expect(await isSettled(trackedA[0]!)).toBe(false);

      capturedB.gate.resolve(makeResponseBytes(JSON.stringify(betaPayload), betaUsage));
      const resultB = await callB;
      expect(resultB.output).toEqual(betaPayload);
      expect(resultB.usage).toEqual({ inputTokens: 6, outputTokens: 4 });
      expect(JSON.stringify(resultB)).not.toContain(SENTINEL);
      await expect(trackedB[0]).resolves.toBeUndefined();

      expect(await isSettled(trackedA[0]!)).toBe(false);
      releaseAbandoned(capturedA.gate, lateKind);
      await expect(trackedA[0]).resolves.toBeUndefined();

      // Verify the same adapter remains usable for a subsequent invocation with its own deadline.
      const trackedC: Promise<unknown>[] = [];
      const callC = adapter.invoke(
        makeStructuredRequest('schema_beta_followup', betaSchema, 29, 'followup prompt'),
        { trackCompletion: (work) => trackedC.push(work) },
      );
      await vi.advanceTimersByTimeAsync(25);
      const capturedC = calls.get('schema_beta_followup')!;
      expect(capturedC.body['max_tokens']).toBe(29);
      expect(capturedC.signal.aborted).toBe(false);
      const followupBeta = { kind: 'beta' as const, label: 'after-timeout', enabled: false };
      capturedC.gate.resolve(makeResponseBytes(JSON.stringify(followupBeta)));
      const resultC = await callC;
      expect(resultC.output).toEqual(followupBeta);
      expect(JSON.stringify(resultC)).not.toContain(SENTINEL);
      await expect(trackedC[0]).resolves.toBeUndefined();
    },
  );
});
