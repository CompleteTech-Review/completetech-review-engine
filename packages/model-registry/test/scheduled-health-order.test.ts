import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ModelRegistryStore,
  type RegistryModelReference,
  type RegistryProbeInput,
  type RegistrySelection,
  registryProviderFingerprint,
} from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { createRuntimeProbeSchedule } from '../src/probe-schedule.js';
import { decideFallbackSubstitution } from '../src/fallback-list.js';
import { RegistryRuntime, type ApprovedRegistryProvider } from '../src/runtime.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const modelId = '22222222-2222-2222-2222-222222222222';
const alternativeId = '33333333-3333-3333-3333-333333333333';
const firstVersion = { modelId, modelVersion: 1 };
const secondVersion = { modelId, modelVersion: 2 };
const alternative = { modelId: alternativeId, modelVersion: 1 };

afterEach(() => vi.useRealTimers());

function selection(reference: RegistryModelReference): RegistrySelection {
  return {
    connection: {
      id: '44444444-4444-4444-4444-444444444444',
      version: 1,
      providerId: 'mock',
      endpointOrigin: 'mock://scheduled-health-fixture',
      vaultReference: 'unused',
      providerFingerprint: registryProviderFingerprint('mock'),
      enabled: true,
      revoked: false,
    },
    model: {
      id: reference.modelId,
      version: reference.modelVersion,
      connectionId: '44444444-4444-4444-4444-444444444444',
      connectionVersion: 1,
      modelAlias: `fixture-${reference.modelId}-${reference.modelVersion}`,
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 2048,
      maxOutputTokens: 64,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    },
    activationReview: null,
  };
}

describe('scheduled probe readback and effective fallback order', () => {
  it('runs two runtime cycles, records exact-version health and reselects from changed eligibility', async () => {
    vi.useFakeTimers();
    const records = new Map<string, RegistryProbeInput>();
    const key = (reference: RegistryModelReference) =>
      `${reference.modelId}:${reference.modelVersion}`;
    let cycle = 1;
    const calls: string[] = [];
    const getSelection = vi.fn(async (_tenant: string, reference: RegistryModelReference) =>
      selection(reference),
    );
    const healthWrites: { modelId: string; modelVersion: number; status: string }[] = [];
    const recordProbe = vi.fn(async (_tenant: string, input: RegistryProbeInput) => {
      records.set(key(input), structuredClone(input));
      healthWrites.push({
        modelId: input.modelId,
        modelVersion: input.modelVersion,
        status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
      });
      calls.push(`${cycle}:${key(input)}:${input.outcome}`);
    });
    const unused = async (): Promise<never> => {
      throw new Error('Unexpected registry operation');
    };
    const store: ModelRegistryStore = {
      getSelection,
      recordProbe,
      recordHealth: unused as ModelRegistryStore['recordHealth'],
      listProbes: unused,
      registerConnection: unused,
      registerModel: unused,
      setConnectionEnabled: unused,
      revokeConnection: unused,
      setModelEnabled: unused,
    };
    let adapterRequests = 0;
    const adapter = new MockProviderAdapter({
      provider: 'mock',
      respond: (request) => {
        adapterRequests += 1;
        if (adapterRequests === 1) throw new Error('synthetic first probe failure');
        return {
          outcome: 'success' as const,
          text: request.structuredOutput ? '{"verdict":"ok"}' : 'ok',
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    });
    const provider: ApprovedRegistryProvider = {
      providerId: 'mock',
      endpointOrigin: 'mock://scheduled-health-fixture',
      requiresCredential: false,
      createAdapter: async () => adapter,
    };
    const runtime = new RegistryRuntime({
      store,
      providers: [provider],
      resolveCredential: unused,
    });
    const schedule = createRuntimeProbeSchedule({
      targets: [firstVersion, secondVersion, alternative].map((reference) => ({
        tenantId,
        reference,
      })),
      intervalMs: 50,
      runtime: {
        probeWithCompletion: (...args) => runtime.probeWithCompletion(...args),
      },
    });
    const readback = () => [...records.values()];
    const decide = (approved: readonly RegistryModelReference[]) => {
      const byVersion = new Map(
        readback().map((entry) => [key(entry), entry.outcome === 'passed']),
      );
      return decideFallbackSubstitution({
        approved,
        snapshot: [
          {
            reference: firstVersion,
            providerId: 'openai',
            providerFingerprint: registryProviderFingerprint('openai'),
            available: byVersion.get(key(firstVersion)) ?? false,
          },
          {
            reference: secondVersion,
            providerId: 'openai',
            providerFingerprint: registryProviderFingerprint('openai'),
            available: byVersion.get(key(secondVersion)) ?? false,
          },
          {
            reference: alternative,
            providerId: 'anthropic',
            providerFingerprint: registryProviderFingerprint('anthropic'),
            available: byVersion.get(key(alternative)) ?? false,
          },
        ],
        blockedProviders: [],
        blockedModels: [],
        otherReviewerFingerprints: [],
      });
    };

    try {
      // First target fails; subsequent probes succeed. Await completion of each complete cycle.
      schedule.start();
      await vi.advanceTimersByTimeAsync(1);
      for (let turn = 0; turn < 30; turn++) await Promise.resolve();
      expect(getSelection).toHaveBeenCalledTimes(6);
      expect(calls).toHaveLength(3);
      expect(healthWrites).toEqual([
        { modelId, modelVersion: 1, status: 'unhealthy' },
        { modelId, modelVersion: 2, status: 'healthy' },
        { modelId: alternativeId, modelVersion: 1, status: 'healthy' },
      ]);
      expect(calls.map((call) => call.slice(2))).toEqual([
        `${key(firstVersion)}:failed`,
        `${key(secondVersion)}:passed`,
        `${key(alternative)}:passed`,
      ]);
      expect(decide([firstVersion, secondVersion, alternative])).toMatchObject({
        outcome: 'substituted',
        selected: secondVersion,
      });

      // Make exact v2 ineligible between cycles, while the failed v1 recovers on its next probe.
      records.set(key(secondVersion), { ...records.get(key(secondVersion))!, outcome: 'failed' });
      expect(decide([firstVersion, secondVersion, alternative])).toMatchObject({
        outcome: 'substituted',
        selected: alternative,
      });
      cycle = 2;
      await vi.advanceTimersByTimeAsync(50);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.slice(3).map((call) => call.slice(2))).toEqual([
        `${key(firstVersion)}:passed`,
        `${key(secondVersion)}:passed`,
        `${key(alternative)}:passed`,
      ]);
      expect(decide([firstVersion, secondVersion, alternative])).toMatchObject({
        outcome: 'substituted',
        selected: firstVersion,
      });
      expect(readback().find((entry) => key(entry) === key(firstVersion))?.outcome).toBe('passed');
      expect(readback().find((entry) => key(entry) === key(secondVersion))?.modelVersion).toBe(2);
    } finally {
      await schedule.stop();
      const count = recordProbe.mock.calls.length;
      await vi.advanceTimersByTimeAsync(200);
      expect(recordProbe).toHaveBeenCalledTimes(count);
    }
  });
});
