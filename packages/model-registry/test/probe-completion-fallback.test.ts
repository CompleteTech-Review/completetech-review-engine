import { afterEach, describe, expect, it, vi } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import type { RegistryRuntime } from '../src/runtime.js';
import { createRuntimeProbeSchedule } from '../src/probe-schedule.js';
import {
  decideFallbackSubstitution,
  type FallbackSubstitutionInput,
} from '../src/fallback-list.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const modelId = '22222222-2222-2222-2222-222222222222';
const firstVersion = { modelId, modelVersion: 1 };
const secondVersion = { modelId, modelVersion: 2 };
const independentFallback = {
  modelId: '33333333-3333-3333-3333-333333333333',
  modelVersion: 1,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());

describe('runtime probe completion and exact-version fallback health', () => {
  it.each(['reject', 'resolve'] as const)(
    'does not start another target after a %s result while completion is pending',
    async (resultOutcome) => {
      vi.useFakeTimers();
      const result = deferred<unknown>();
      const completion = deferred<void>();
      const probeWithCompletion = vi
        .fn<RegistryRuntime['probeWithCompletion']>()
        .mockImplementationOnce(() => ({
          result: result.promise as never,
          completion: completion.promise,
        }))
        .mockResolvedValue({
          result: Promise.resolve(undefined as never),
          completion: Promise.resolve(),
        });
      const schedule = createRuntimeProbeSchedule({
        targets: [
          { tenantId, reference: firstVersion },
          { tenantId, reference: secondVersion },
          { tenantId, reference: independentFallback },
        ],
        intervalMs: 10,
        runtime: { probeWithCompletion },
      });

      try {
        schedule.start();
        await vi.advanceTimersByTimeAsync(100);
        expect(probeWithCompletion).toHaveBeenCalledTimes(1);
        expect(probeWithCompletion.mock.calls[0]![1]).toEqual(firstVersion);

        if (resultOutcome === 'reject') result.reject(new Error('probe denied'));
        else result.resolve({ health: 'healthy' });
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(100);
        expect(probeWithCompletion).toHaveBeenCalledTimes(1);

        completion.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(probeWithCompletion).toHaveBeenCalledTimes(3);
        expect(probeWithCompletion.mock.calls[1]![1]).toEqual(secondVersion);
        expect(probeWithCompletion.mock.calls[2]![1]).toEqual(independentFallback);
      } finally {
        completion.resolve();
        await schedule.stop();
      }
    },
  );

  it('stop waits for outstanding completion and clears the next timer', async () => {
    vi.useFakeTimers();
    const result = deferred<unknown>();
    const completion = deferred<void>();
    const probeWithCompletion = vi
      .fn<RegistryRuntime['probeWithCompletion']>()
      .mockImplementation(() => ({
        result: result.promise as never,
        completion: completion.promise,
      }));
    const schedule = createRuntimeProbeSchedule({
      targets: [{ tenantId, reference: firstVersion }],
      intervalMs: 10,
      runtime: { probeWithCompletion },
    });
    try {
      schedule.start();
      await vi.advanceTimersByTimeAsync(0);
      result.resolve(undefined);
      await Promise.resolve();
      let stopped = false;
      const stopping = schedule.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(probeWithCompletion.mock.calls[0]![2]?.aborted).toBe(true);
      expect(stopped).toBe(false);
      completion.resolve();
      await stopping;
      await vi.advanceTimersByTimeAsync(100);
      expect(stopped).toBe(true);
      expect(probeWithCompletion).toHaveBeenCalledTimes(1);
    } finally {
      completion.resolve();
      await schedule.stop();
    }
  });

  it('selects the first approved healthy exact version that is independent', () => {
    const openai = registryProviderFingerprint('openai');
    const anthropic = registryProviderFingerprint('anthropic');
    const healthByExactVersion = new Map([
      [`${modelId}:1`, 'healthy'],
      [`${modelId}:2`, 'healthy'],
      [`${independentFallback.modelId}:1`, 'healthy'],
    ]);
    const eligible = (reference: typeof firstVersion) =>
      healthByExactVersion.get(`${reference.modelId}:${reference.modelVersion}`) === 'healthy';
    const input: FallbackSubstitutionInput = {
      approved: [independentFallback, secondVersion, firstVersion],
      snapshot: [
        {
          reference: firstVersion,
          providerId: 'openai',
          providerFingerprint: openai,
          available: eligible(firstVersion),
        },
        {
          reference: secondVersion,
          providerId: 'openai',
          providerFingerprint: openai,
          available: eligible(secondVersion),
        },
        {
          reference: independentFallback,
          providerId: 'anthropic',
          providerFingerprint: anthropic,
          available: eligible(independentFallback),
        },
      ],
      blockedProviders: [],
      blockedModels: [],
      otherReviewerFingerprints: [],
    };

    expect(decideFallbackSubstitution(input)).toMatchObject({
      outcome: 'substituted',
      selected: independentFallback,
    });
    expect(
      decideFallbackSubstitution({ ...input, approved: [secondVersion, independentFallback] }),
    ).toMatchObject({ outcome: 'substituted', selected: secondVersion });
  });

  it('does not let another version health qualify the approved version, and returns no candidate when all are ineligible', () => {
    const openai = registryProviderFingerprint('openai');
    const anthropic = registryProviderFingerprint('anthropic');
    const healthByExactVersion = new Map([[`${modelId}:1`, 'healthy']]);
    const eligible = (reference: typeof firstVersion) =>
      healthByExactVersion.get(`${reference.modelId}:${reference.modelVersion}`) === 'healthy';
    const result = decideFallbackSubstitution({
      approved: [secondVersion, independentFallback],
      snapshot: [
        {
          reference: secondVersion,
          providerId: 'openai',
          providerFingerprint: openai,
          available: eligible(secondVersion),
        },
        {
          reference: independentFallback,
          providerId: 'anthropic',
          providerFingerprint: anthropic,
          available: eligible(independentFallback),
        },
      ],
      blockedProviders: [],
      blockedModels: [],
      otherReviewerFingerprints: [],
    });

    expect(result).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: secondVersion, reason: 'unavailable' },
        { reference: independentFallback, reason: 'unavailable' },
      ],
    });
  });
});
