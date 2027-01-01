import { describe, expect, it, vi } from 'vitest';
import { registryProviderFingerprint, type RegistryModelReference } from '@ctr/db';
import { decideFallbackSubstitution } from '../src/fallback-list.js';
import { createRuntimeProbeSchedule, type RegistryRuntime } from '../src/index.js';

type ProbeResult = Awaited<ReturnType<RegistryRuntime['probeWithCompletion']>['result']>;

const tenantA = '11111111-1111-1111-1111-111111111111';
const tenantB = '33333333-3333-3333-3333-333333333333';
const sharedModelId = '22222222-2222-2222-2222-222222222222';
const revision1: RegistryModelReference = { modelId: sharedModelId, modelVersion: 1 };
const revision2: RegistryModelReference = { modelId: sharedModelId, modelVersion: 2 };
const openaiFingerprint = registryProviderFingerprint('openai');

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface RecordedProbe {
  tenantId: string;
  reference: RegistryModelReference;
  identity: string;
  signal: AbortSignal;
  result: Deferred<void>;
  completion: Deferred<void>;
}

const identityOf = (tenantId: string, reference: RegistryModelReference): string =>
  `${tenantId}:${reference.modelId}:${reference.modelVersion}`;

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function createHarness(
  observations: Map<string, boolean>,
  options?: { onResultSettled?: (entry: RecordedProbe, healthy: boolean) => void },
) {
  const calls: RecordedProbe[] = [];
  const probeWithCompletion = vi.fn<RegistryRuntime['probeWithCompletion']>(
    (tenantId: string, reference: RegistryModelReference, signal?: AbortSignal) => {
      const result = deferred<void>();
      const completion = deferred<void>();
      const identity = identityOf(tenantId, reference);
      const entry: RecordedProbe = {
        tenantId,
        reference: { ...reference },
        identity,
        signal: signal!,
        result,
        completion,
      };
      calls.push(entry);
      result.promise.then(
        () => {
          observations.set(identity, true);
          options?.onResultSettled?.(entry, true);
        },
        () => {
          observations.set(identity, false);
          options?.onResultSettled?.(entry, false);
        },
      );
      return {
        result: result.promise as unknown as Promise<ProbeResult>,
        completion: completion.promise,
      };
    },
  );
  const settleAll = () => {
    for (const entry of calls) {
      entry.result.resolve();
      entry.completion.resolve();
    }
  };
  return { calls, probeWithCompletion, settleAll };
}

function decideForTenant(
  tenantId: string,
  observations: Map<string, boolean>,
  approved: readonly RegistryModelReference[],
) {
  return decideFallbackSubstitution({
    approved,
    snapshot: [revision1, revision2].map((reference) => ({
      reference,
      providerId: 'openai' as const,
      providerFingerprint: openaiFingerprint,
      available: observations.get(identityOf(tenantId, reference)) === true,
    })),
    blockedProviders: [],
    blockedModels: [],
    otherReviewerFingerprints: [],
  });
}

describe('scheduled probe revision isolation', () => {
  it('isolates health per revision across alternating failures, gates cleanup on success, and stops between result and completion', async () => {
    vi.useFakeTimers();
    const observations = new Map<string, boolean>();
    const harness = createHarness(observations);
    const schedule = createRuntimeProbeSchedule({
      targets: [
        { tenantId: tenantA, reference: revision1 },
        { tenantId: tenantA, reference: revision2 },
      ],
      intervalMs: 10,
      runtime: { probeWithCompletion: harness.probeWithCompletion },
    });

    try {
      schedule.start();
      await flushMicrotasks();

      // Cycle 1: revision1 fails; its health must not satisfy revision2 before revision2 reports.
      expect(harness.calls).toHaveLength(1);
      const c1v1 = harness.calls[0]!;
      expect(c1v1.identity).toBe(identityOf(tenantA, revision1));

      c1v1.result.reject(new Error('revision1 unhealthy'));
      await flushMicrotasks();
      expect(observations.get(identityOf(tenantA, revision1))).toBe(false);
      expect(observations.has(identityOf(tenantA, revision2))).toBe(false);

      // Cleanup gates revision2 even after revision1's result rejects.
      await vi.advanceTimersByTimeAsync(50);
      expect(harness.calls).toHaveLength(1);

      c1v1.completion.resolve();
      await flushMicrotasks();
      expect(harness.calls).toHaveLength(2);
      const c1v2 = harness.calls[1]!;
      expect(c1v2.identity).toBe(identityOf(tenantA, revision2));

      c1v2.result.resolve();
      await flushMicrotasks();
      expect(observations.get(identityOf(tenantA, revision2))).toBe(true);

      // Cleanup gates the next cycle even after a successful result.
      await vi.advanceTimersByTimeAsync(50);
      expect(harness.calls).toHaveLength(2);

      // Rollover decision in Cycle 1 selects revision2 and rejects revision1.
      expect(decideForTenant(tenantA, observations, [revision1, revision2])).toEqual({
        outcome: 'substituted',
        selected: revision2,
        providerFingerprint: openaiFingerprint,
        rejected: [{ reference: revision1, reason: 'unavailable' }],
      });
      // revision2's healthy result cannot stand in for revision1.
      expect(decideForTenant(tenantA, observations, [revision1])).toEqual({
        outcome: 'no_candidate',
        rejected: [{ reference: revision1, reason: 'unavailable' }],
      });

      c1v2.completion.resolve();
      await vi.advanceTimersByTimeAsync(10);

      // Cycle 2: alternate failures — revision1 succeeds, revision2 fails.
      expect(harness.calls).toHaveLength(3);
      const c2v1 = harness.calls[2]!;
      expect(c2v1.identity).toBe(identityOf(tenantA, revision1));

      c2v1.result.resolve();
      await flushMicrotasks();
      expect(observations.get(identityOf(tenantA, revision1))).toBe(true);

      // Cleanup gates revision2 even after revision1 succeeds.
      await vi.advanceTimersByTimeAsync(50);
      expect(harness.calls).toHaveLength(3);

      c2v1.completion.resolve();
      await flushMicrotasks();
      expect(harness.calls).toHaveLength(4);
      const c2v2 = harness.calls[3]!;
      expect(c2v2.identity).toBe(identityOf(tenantA, revision2));

      c2v2.result.reject(new Error('revision2 unhealthy'));
      await flushMicrotasks();
      expect(observations.get(identityOf(tenantA, revision2))).toBe(false);

      // An older healthy result on revision1 cannot stand in for the newer failing revision2.
      expect(decideForTenant(tenantA, observations, [revision2])).toEqual({
        outcome: 'no_candidate',
        rejected: [{ reference: revision2, reason: 'unavailable' }],
      });
      expect(decideForTenant(tenantA, observations, [revision2, revision1])).toEqual({
        outcome: 'substituted',
        selected: revision1,
        providerFingerprint: openaiFingerprint,
        rejected: [{ reference: revision2, reason: 'unavailable' }],
      });

      c2v2.completion.resolve();
      await vi.advanceTimersByTimeAsync(10);

      // Cycle 3: stop between result settlement and completion to prevent the next cycle.
      expect(harness.calls).toHaveLength(5);
      const c3v1 = harness.calls[4]!;
      expect(c3v1.identity).toBe(identityOf(tenantA, revision1));

      c3v1.result.resolve();
      await flushMicrotasks();

      let stopped = false;
      const stopPromise = schedule.stop().then(() => {
        stopped = true;
      });
      await flushMicrotasks();
      expect(c3v1.signal.aborted).toBe(true);
      expect(stopped).toBe(false);

      await vi.advanceTimersByTimeAsync(100);
      expect(harness.calls).toHaveLength(5);

      c3v1.completion.resolve();
      await stopPromise;
      expect(stopped).toBe(true);

      await vi.advanceTimersByTimeAsync(100);
      expect(harness.calls).toHaveLength(5);
      expect(harness.calls.map((c) => c.identity)).toEqual([
        identityOf(tenantA, revision1),
        identityOf(tenantA, revision2),
        identityOf(tenantA, revision1),
        identityOf(tenantA, revision2),
        identityOf(tenantA, revision1),
      ]);
    } finally {
      harness.settleAll();
      await schedule.stop();
      vi.useRealTimers();
    }
  });

  it('isolates another tenant reusing the same model identifiers across cycles and stop', async () => {
    vi.useFakeTimers();
    const observations = new Map<string, boolean>();
    const harness = createHarness(observations);
    const schedule = createRuntimeProbeSchedule({
      targets: [
        { tenantId: tenantA, reference: revision1 },
        { tenantId: tenantA, reference: revision2 },
        { tenantId: tenantB, reference: revision1 },
        { tenantId: tenantB, reference: revision2 },
      ],
      intervalMs: 10,
      runtime: { probeWithCompletion: harness.probeWithCompletion },
    });

    try {
      schedule.start();
      await flushMicrotasks();

      // Cycle 1: tenantA has rev1 failing / rev2 passing; tenantB has rev1 passing / rev2 failing.
      const outcomesCycle1 = [false, true, true, false];
      const expectedIdentities = [
        identityOf(tenantA, revision1),
        identityOf(tenantA, revision2),
        identityOf(tenantB, revision1),
        identityOf(tenantB, revision2),
      ];

      for (let i = 0; i < outcomesCycle1.length; i++) {
        expect(harness.calls).toHaveLength(i + 1);
        const call = harness.calls[i]!;
        expect(call.identity).toBe(expectedIdentities[i]);
        if (outcomesCycle1[i]) call.result.resolve();
        else call.result.reject(new Error(`failed ${call.identity}`));
        await flushMicrotasks();
        // Cleanup must gate the next target regardless of pass/fail.
        await vi.advanceTimersByTimeAsync(25);
        expect(harness.calls).toHaveLength(i + 1);
        call.completion.resolve();
        await flushMicrotasks();
      }

      // Tenant A and Tenant B observe distinct health for identical model IDs and versions.
      expect(decideForTenant(tenantA, observations, [revision1, revision2])).toEqual({
        outcome: 'substituted',
        selected: revision2,
        providerFingerprint: openaiFingerprint,
        rejected: [{ reference: revision1, reason: 'unavailable' }],
      });
      expect(decideForTenant(tenantB, observations, [revision1, revision2])).toEqual({
        outcome: 'substituted',
        selected: revision1,
        providerFingerprint: openaiFingerprint,
        rejected: [],
      });
      expect(decideForTenant(tenantB, observations, [revision2, revision1])).toEqual({
        outcome: 'substituted',
        selected: revision1,
        providerFingerprint: openaiFingerprint,
        rejected: [{ reference: revision2, reason: 'unavailable' }],
      });
      // Tenant B's healthy revision1 must not stand in for Tenant A's failing revision1.
      expect(decideForTenant(tenantA, observations, [revision1])).toEqual({
        outcome: 'no_candidate',
        rejected: [{ reference: revision1, reason: 'unavailable' }],
      });
      // Tenant A's healthy revision2 must not stand in for Tenant B's failing revision2.
      expect(decideForTenant(tenantB, observations, [revision2])).toEqual({
        outcome: 'no_candidate',
        rejected: [{ reference: revision2, reason: 'unavailable' }],
      });

      // Cycle 2: start after intervalMs, alternate Tenant B revision1 to fail,
      // and stop between Tenant B revision1's result and completion.
      await vi.advanceTimersByTimeAsync(10);
      expect(harness.calls).toHaveLength(5);

      const c2a1 = harness.calls[4]!;
      expect(c2a1.identity).toBe(identityOf(tenantA, revision1));
      c2a1.result.resolve();
      c2a1.completion.resolve();
      await flushMicrotasks();

      const c2a2 = harness.calls[5]!;
      expect(c2a2.identity).toBe(identityOf(tenantA, revision2));
      c2a2.result.reject(new Error('tenantA rev2 unhealthy'));
      c2a2.completion.resolve();
      await flushMicrotasks();

      const c2b1 = harness.calls[6]!;
      expect(c2b1.identity).toBe(identityOf(tenantB, revision1));
      c2b1.result.reject(new Error('tenantB rev1 unhealthy'));
      await flushMicrotasks();

      let stopped = false;
      const stopPromise = schedule.stop().then(() => {
        stopped = true;
      });
      await flushMicrotasks();
      expect(c2b1.signal.aborted).toBe(true);
      expect(stopped).toBe(false);

      await vi.advanceTimersByTimeAsync(100);
      expect(harness.calls).toHaveLength(7);

      c2b1.completion.resolve();
      await stopPromise;
      expect(stopped).toBe(true);

      await vi.advanceTimersByTimeAsync(100);
      expect(harness.calls).toHaveLength(7);

      // Tenant A flipped to rev1; Tenant B now has no healthy revision.
      expect(decideForTenant(tenantA, observations, [revision1, revision2])).toEqual({
        outcome: 'substituted',
        selected: revision1,
        providerFingerprint: openaiFingerprint,
        rejected: [],
      });
      expect(decideForTenant(tenantA, observations, [revision2, revision1])).toEqual({
        outcome: 'substituted',
        selected: revision1,
        providerFingerprint: openaiFingerprint,
        rejected: [{ reference: revision2, reason: 'unavailable' }],
      });
      expect(decideForTenant(tenantB, observations, [revision1, revision2])).toEqual({
        outcome: 'no_candidate',
        rejected: [
          { reference: revision1, reason: 'unavailable' },
          { reference: revision2, reason: 'unavailable' },
        ],
      });
    } finally {
      harness.settleAll();
      await schedule.stop();
      vi.useRealTimers();
    }
  });
});
