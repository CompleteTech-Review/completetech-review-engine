import {
  ProviderError,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
} from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  probeProviderCapabilities,
  probeProviderCapabilitiesWithCompletion,
} from '../src/probe.js';

const MODEL = 'synthetic-probe-model';
const USAGE = { inputTokens: 2, outputTokens: 3 };
const PHASES = ['invalid_request', 'cancelled'] as const;
type Phase = (typeof PHASES)[number];
type Failure = 'success' | 'other-kind' | 'untyped';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function phaseOf<T>(
  request: ProviderRequest<T>,
  options?: ProviderCallOptions,
): Phase | 'positive' {
  if (request.structuredOutput?.name === '') return 'invalid_request';
  if (options?.signal?.aborted) return 'cancelled';
  return 'positive';
}

function successfulResponse<T>(request: ProviderRequest<T>): ProviderResponse<T> {
  return {
    provider: 'mock',
    model: request.model,
    text: request.structuredOutput ? '{"verdict":"ok"}' : 'ok',
    output: request.structuredOutput ? ({ verdict: 'ok' } as T) : undefined,
    finishReason: 'stop',
    usage: USAGE,
  };
}

function adapter(
  invoke: <T>(
    request: ProviderRequest<T>,
    options?: ProviderCallOptions,
  ) => Promise<ProviderResponse<T>>,
  trace: string[],
): ProviderAdapter {
  return {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    invoke,
    async *stream() {
      trace.push('stream:plain');
      yield { type: 'text_delta', text: 'ok' } satisfies ProviderStreamEvent;
      yield {
        type: 'completed',
        finishReason: 'stop',
        usage: USAGE,
      } satisfies ProviderStreamEvent;
    },
  };
}

function invokeFailure<T>(phase: Phase, failure: Failure): ProviderResponse<T> {
  if (failure === 'success') {
    return {
      provider: 'mock',
      model: MODEL,
      text: 'unexpected success',
      output: undefined,
      finishReason: 'stop',
      usage: USAGE,
    };
  }
  if (failure === 'other-kind') {
    throw new ProviderError({
      provider: 'mock',
      kind: phase === 'invalid_request' ? 'cancelled' : 'invalid_request',
    });
  }
  throw new Error('private adapter detail that must not escape');
}

describe('probe negative phase conformance', () => {
  const entryPoints = {
    direct: (provider: ProviderAdapter) => ({ result: probeProviderCapabilities(provider, MODEL) }),
    completion: (provider: ProviderAdapter) =>
      probeProviderCapabilitiesWithCompletion(provider, MODEL),
  };

  it.each(Object.entries(entryPoints))(
    '%s independently rejects success, cross-phase errors and untyped errors in both negative phases',
    async (_entryPoint, run) => {
      for (const phase of PHASES) {
        for (const failure of ['success', 'other-kind', 'untyped'] as const) {
          const trace: string[] = [];
          const provider = adapter(async (request, options) => {
            const current = phaseOf(request, options);
            trace.push(current);
            if (current === phase) return invokeFailure(phase, failure);
            if (current === 'positive') return successfulResponse(request);
            throw new ProviderError({ provider: 'mock', kind: current });
          }, trace);
          const probe = run(provider);

          await expect(probe.result).rejects.toMatchObject({
            provider: 'mock',
            kind: 'output_invalid',
            message: expect.not.stringContaining('private adapter detail'),
          });
          if ('completion' in probe) await probe.completion;
          expect(trace).toEqual(phase === 'invalid_request' ? [phase] : PHASES);
          expect(trace).not.toContain('positive');
        }
      }
    },
  );

  it('drains tracked work registered by phase one when phase two rejects', async () => {
    const workStarted = deferred<void>();
    const releaseWork = deferred<void>();
    const trace: string[] = [];
    const provider = adapter(async (request, options) => {
      const phase = phaseOf(request, options);
      trace.push(phase);
      if (phase === 'invalid_request') {
        options?.trackCompletion?.(
          (async () => {
            workStarted.resolve();
            await releaseWork.promise;
          })(),
        );
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      if (phase === 'cancelled') {
        await workStarted.promise;
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      }
      return successfulResponse(request);
    }, trace);
    const probe = probeProviderCapabilitiesWithCompletion(provider, MODEL);
    await expect(probe.result).rejects.toMatchObject({ kind: 'output_invalid' });
    let completed = false;
    void probe.completion.then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    releaseWork.resolve();
    await probe.completion;
    expect(completed).toBe(true);
    expect(trace).toEqual([...PHASES]);
  });

  it('accepts the valid four-step trace and counts only the positive invoke and stream', async () => {
    const trace: string[] = [];
    const provider = adapter(async (request, options) => {
      const phase = phaseOf(request, options);
      trace.push(phase);
      if (phase === 'invalid_request') {
        throw new ProviderError({ provider: 'mock', kind: phase });
      }
      if (phase === 'cancelled') {
        throw new ProviderError({ provider: 'mock', kind: phase });
      }
      return successfulResponse(request);
    }, trace);

    const receipt = await probeProviderCapabilities(provider, MODEL);

    expect(trace).toEqual([...PHASES, 'positive', 'stream:plain']);
    expect(receipt.usage).toEqual({ inputTokens: 4, outputTokens: 6 });
    expect(receipt.checks).toEqual([
      'invalid_request_rejection',
      'pre_cancel_rejection',
      'structured_invoke',
      'stream_completion',
    ]);
  });
});
