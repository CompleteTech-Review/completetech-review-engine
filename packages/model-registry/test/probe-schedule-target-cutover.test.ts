import { afterEach, describe, expect, it, vi } from 'vitest';
import { registryProviderFingerprint, type RegistryModelReference } from '@ctr/db';
import type { RegistryRuntime } from '../src/runtime.js';
import { decideFallbackSubstitution, effectiveFallbackPriorities } from '../src/fallback-list.js';
import { createProbeScheduleTargetCutover } from '../src/probe-schedule-target-cutover.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const retainedModel: RegistryModelReference = {
  modelId: '22222222-2222-2222-2222-222222222222',
  modelVersion: 1,
};
const retiredModel: RegistryModelReference = {
  modelId: '33333333-3333-3333-3333-333333333333',
  modelVersion: 1,
};
const replacementModel: RegistryModelReference = {
  modelId: '33333333-3333-3333-3333-333333333333',
  modelVersion: 2,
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

function key(ref: RegistryModelReference): string {
  return `${ref.modelId}:${ref.modelVersion}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('probe schedule target cutover', () => {
  it('validates invalid and duplicate replacement targets before disturbing the active schedule', async () => {
    vi.useFakeTimers();
    const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(() => ({
      result: Promise.resolve(undefined as never),
      completion: Promise.resolve(),
    }));
    const cutover = createProbeScheduleTargetCutover({ runtime: { probeWithCompletion } });

    try {
      await cutover.replace({
        targets: [{ tenantId, reference: retainedModel }],
        intervalMs: 100,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(probeWithCompletion).toHaveBeenCalledTimes(1);

      const signal = probeWithCompletion.mock.calls[0]![2];
      await expect(
        cutover.replace({
          targets: [
            { tenantId, reference: retainedModel },
            { tenantId, reference: retainedModel },
          ],
          intervalMs: 100,
        }),
      ).rejects.toThrow(TypeError);
      await expect(
        cutover.replace({
          targets: [{ tenantId, reference: replacementModel }],
          intervalMs: 0,
        }),
      ).rejects.toThrow(TypeError);

      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      expect(probeWithCompletion).toHaveBeenCalledTimes(2);
      expect(probeWithCompletion.mock.calls[1]![1]).toEqual(retainedModel);
    } finally {
      await cutover.stop();
    }
  });

  it.each(['resolve', 'reject'] as const)(
    'waits for previous stop and tracked completion after a %s result before starting replacement',
    async (outcome) => {
      vi.useFakeTimers();
      const firstResult = deferred<unknown>();
      const firstCompletion = deferred<void>();
      const calls: Array<{ ref: RegistryModelReference; signal: AbortSignal | undefined }> = [];

      const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(
        (_tenant, reference, signal) => {
          calls.push({ ref: reference, signal });
          if (calls.length === 1) {
            return {
              result: firstResult.promise as never,
              completion: firstCompletion.promise,
            };
          }
          return {
            result: Promise.resolve(undefined as never),
            completion: Promise.resolve(),
          };
        },
      );

      const cutover = createProbeScheduleTargetCutover({ runtime: { probeWithCompletion } });

      try {
        await cutover.replace({
          targets: [
            { tenantId, reference: retiredModel },
            { tenantId, reference: retainedModel },
          ],
          intervalMs: 50,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toHaveLength(1);
        expect(calls[0]!.ref).toEqual(retiredModel);

        let replaced = false;
        const replacing = cutover
          .replace({
            targets: [
              { tenantId, reference: retainedModel },
              { tenantId, reference: replacementModel },
            ],
            intervalMs: 50,
          })
          .then(() => {
            replaced = true;
          });

        await Promise.resolve();
        expect(calls[0]!.signal?.aborted).toBe(true);
        expect(replaced).toBe(false);

        if (outcome === 'resolve') firstResult.resolve({ health: 'healthy' });
        else firstResult.reject(new Error('probe denied'));
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(200);
        expect(replaced).toBe(false);
        expect(calls).toHaveLength(1);

        firstCompletion.resolve();
        await replacing;
        expect(replaced).toBe(true);

        await vi.advanceTimersByTimeAsync(0);
        expect(calls.slice(1).map((c) => key(c.ref))).toEqual([
          key(retainedModel),
          key(replacementModel),
        ]);

        // Advance through multiple intervals and confirm retired version is never probed again.
        await vi.advanceTimersByTimeAsync(200);
        const afterCutover = calls.slice(1).map((c) => key(c.ref));
        expect(afterCutover).not.toContain(key(retiredModel));
        expect(
          afterCutover.filter((id) => id === key(retainedModel)).length,
        ).toBeGreaterThanOrEqual(2);
        expect(
          afterCutover.filter((id) => id === key(replacementModel)).length,
        ).toBeGreaterThanOrEqual(2);
      } finally {
        firstCompletion.resolve();
        await cutover.stop();
      }
    },
  );

  it('removes a target, retains another, replaces a model version and leaves no stale timer', async () => {
    vi.useFakeTimers();
    const probed: string[] = [];
    const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(
      (_tenant, reference) => {
        probed.push(key(reference));
        return {
          result: Promise.resolve(undefined as never),
          completion: Promise.resolve(),
        };
      },
    );

    const cutover = createProbeScheduleTargetCutover({ runtime: { probeWithCompletion } });

    try {
      await cutover.replace({
        targets: [
          { tenantId, reference: retainedModel },
          { tenantId, reference: retiredModel },
        ],
        intervalMs: 100,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(probed).toEqual([key(retainedModel), key(retiredModel)]);

      probed.length = 0;
      await cutover.replace({
        targets: [
          { tenantId, reference: retainedModel },
          { tenantId, reference: replacementModel },
        ],
        intervalMs: 100,
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(probed).not.toContain(key(retiredModel));
      expect(probed.every((id) => id === key(retainedModel) || id === key(replacementModel))).toBe(
        true,
      );
      expect(probed.slice(0, 2)).toEqual([key(retainedModel), key(replacementModel)]);

      // Remove replacementModel as well, retaining only retainedModel.
      probed.length = 0;
      await cutover.replace({
        targets: [{ tenantId, reference: retainedModel }],
        intervalMs: 100,
      });
      await vi.advanceTimersByTimeAsync(300);
      expect(probed.every((id) => id === key(retainedModel))).toBe(true);
      expect(probed.length).toBeGreaterThanOrEqual(3);
    } finally {
      await cutover.stop();
    }
  });

  it('serializes concurrent target replacements', async () => {
    vi.useFakeTimers();
    const firstCompletion = deferred<void>();
    const secondCompletion = deferred<void>();
    const events: string[] = [];

    let callCount = 0;
    const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(
      (_tenant, reference) => {
        callCount += 1;
        events.push(`start:${key(reference)}`);
        if (callCount === 1) {
          return {
            result: Promise.resolve(undefined as never),
            completion: firstCompletion.promise,
          };
        }
        if (callCount === 2) {
          return {
            result: Promise.resolve(undefined as never),
            completion: secondCompletion.promise,
          };
        }
        return {
          result: Promise.resolve(undefined as never),
          completion: Promise.resolve(),
        };
      },
    );

    const cutover = createProbeScheduleTargetCutover({ runtime: { probeWithCompletion } });

    try {
      await cutover.replace({
        targets: [{ tenantId, reference: retiredModel }],
        intervalMs: 50,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual([`start:${key(retiredModel)}`]);

      let firstDone = false;
      let secondDone = false;
      const r1 = cutover
        .replace({
          targets: [{ tenantId, reference: retainedModel }],
          intervalMs: 50,
        })
        .then(() => {
          firstDone = true;
          events.push('done:1');
        });
      const r2 = cutover
        .replace({
          targets: [{ tenantId, reference: replacementModel }],
          intervalMs: 50,
        })
        .then(() => {
          secondDone = true;
          events.push('done:2');
        });

      await Promise.resolve();
      expect(firstDone).toBe(false);
      expect(secondDone).toBe(false);

      firstCompletion.resolve();
      await r1;
      await vi.advanceTimersByTimeAsync(0);
      expect(firstDone).toBe(true);
      expect(secondDone).toBe(false);

      secondCompletion.resolve();
      await r2;
      await vi.advanceTimersByTimeAsync(0);
      expect(secondDone).toBe(true);
      expect(events).toEqual([
        `start:${key(retiredModel)}`,
        `start:${key(retainedModel)}`,
        'done:1',
        `start:${key(replacementModel)}`,
        'done:2',
      ]);
    } finally {
      firstCompletion.resolve();
      secondCompletion.resolve();
      await cutover.stop();
    }
  });

  it('prevents queued restarts when shut down mid-transition', async () => {
    vi.useFakeTimers();
    const firstResult = deferred<unknown>();
    const firstCompletion = deferred<void>();
    const probed: string[] = [];

    const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(
      (_tenant, reference) => {
        probed.push(key(reference));
        return {
          result: firstResult.promise as never,
          completion: firstCompletion.promise,
        };
      },
    );

    const cutover = createProbeScheduleTargetCutover({ runtime: { probeWithCompletion } });

    try {
      await cutover.replace({
        targets: [{ tenantId, reference: retiredModel }],
        intervalMs: 25,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(probed).toEqual([key(retiredModel)]);

      const r1 = cutover.replace({
        targets: [{ tenantId, reference: retainedModel }],
        intervalMs: 25,
      });
      const r2 = cutover.replace({
        targets: [{ tenantId, reference: replacementModel }],
        intervalMs: 25,
      });

      let stopped = false;
      const stopping = cutover.stop().then(() => {
        stopped = true;
      });

      firstResult.resolve(undefined);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(200);
      expect(stopped).toBe(false);
      expect(probed).toEqual([key(retiredModel)]);

      firstCompletion.resolve();
      await Promise.all([r1, r2, stopping]);
      expect(stopped).toBe(true);

      // Calling replace after shutdown must remain a no-op.
      await cutover.replace({
        targets: [{ tenantId, reference: replacementModel }],
        intervalMs: 25,
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(probed).toEqual([key(retiredModel)]);
    } finally {
      firstCompletion.resolve();
      await cutover.stop();
    }
  });

  it('leaves existing fallback ordering and exact-version selection untouched', async () => {
    vi.useFakeTimers();
    const openai = registryProviderFingerprint('openai');
    const anthropic = registryProviderFingerprint('anthropic');
    const existing = [retainedModel, retiredModel, replacementModel];
    const ordered = [replacementModel, retainedModel, retiredModel];

    const prioritiesBefore = effectiveFallbackPriorities(ordered, existing);

    const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(() => ({
      result: Promise.resolve(undefined as never),
      completion: Promise.resolve(),
    }));
    const cutover = createProbeScheduleTargetCutover({ runtime: { probeWithCompletion } });

    try {
      await cutover.replace({
        targets: [
          { tenantId, reference: retiredModel },
          { tenantId, reference: retainedModel },
        ],
        intervalMs: 50,
      });
      await vi.advanceTimersByTimeAsync(0);
      await cutover.replace({
        targets: [
          { tenantId, reference: retainedModel },
          { tenantId, reference: replacementModel },
        ],
        intervalMs: 50,
      });
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      await cutover.stop();
    }

    const prioritiesAfter = effectiveFallbackPriorities(ordered, existing);
    expect(prioritiesAfter).toEqual(prioritiesBefore);

    const decision = decideFallbackSubstitution({
      approved: ordered,
      snapshot: [
        {
          reference: retainedModel,
          providerId: 'openai',
          providerFingerprint: openai,
          available: true,
        },
        {
          reference: retiredModel,
          providerId: 'anthropic',
          providerFingerprint: anthropic,
          available: true,
        },
        {
          reference: replacementModel,
          providerId: 'anthropic',
          providerFingerprint: anthropic,
          available: false,
        },
      ],
      blockedProviders: [],
      blockedModels: [],
      otherReviewerFingerprints: [],
    });

    expect(decision).toEqual({
      outcome: 'substituted',
      selected: retainedModel,
      providerFingerprint: openai,
      rejected: [{ reference: replacementModel, reason: 'unavailable' }],
    });
  });

  it('rejects invalid constructor options', () => {
    expect(() =>
      createProbeScheduleTargetCutover(null as unknown as { runtime: RegistryRuntime }),
    ).toThrow(TypeError);
    expect(() =>
      createProbeScheduleTargetCutover({
        runtime: {} as Pick<RegistryRuntime, 'probeWithCompletion'>,
      }),
    ).toThrow(TypeError);
  });
});
