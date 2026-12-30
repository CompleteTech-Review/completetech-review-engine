import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import { runIndependentDualSmoke } from '../src/dual-preset.js';
import { decideFallbackSubstitution } from '../src/fallback-list.js';
import type { IndependentVoteSelection } from '../src/independence.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);
const deepRef = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const preferred = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const sharedVendor = { modelId: '33333333-3333-3333-3333-333333333333', modelVersion: 1 };
const sameModelAlias = { modelId: '44444444-4444-4444-4444-444444444444', modelVersion: 1 };
const replacement = { modelId: '55555555-5555-5555-5555-555555555555', modelVersion: 1 };
const openai = registryProviderFingerprint('openai');
const anthropic = registryProviderFingerprint('anthropic');
const mockProvider = registryProviderFingerprint('mock');
const canonical = new Map([
  [`${deepRef.modelId}:${deepRef.modelVersion}`, 'canonical-deep'],
  [`${preferred.modelId}:${preferred.modelVersion}`, 'canonical-preferred'],
  [`${sharedVendor.modelId}:${sharedVendor.modelVersion}`, 'canonical-shared-vendor'],
  [`${sameModelAlias.modelId}:${sameModelAlias.modelVersion}`, 'canonical-deep'],
  [`${replacement.modelId}:${replacement.modelVersion}`, 'canonical-replacement'],
]);
const pr = { title: 'Guard empty input', diff: '+ if (!input) return null;' };

type Tier = 'deep' | 'verifier';
type TurnResult = { finding: string; vote: 'agree' | 'disagree' | 'abstain' };

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function snapshot(preferredAvailable = false) {
  return [
    {
      reference: deepRef,
      providerId: 'openai' as const,
      providerFingerprint: openai,
      available: true,
    },
    {
      reference: preferred,
      providerId: 'anthropic' as const,
      providerFingerprint: anthropic,
      available: preferredAvailable,
    },
    {
      reference: sharedVendor,
      providerId: 'openai' as const,
      providerFingerprint: openai,
      available: true,
    },
    {
      reference: sameModelAlias,
      providerId: 'openai' as const,
      providerFingerprint: openai,
      available: true,
    },
    {
      reference: replacement,
      providerId: 'mock' as const,
      providerFingerprint: mockProvider,
      available: true,
    },
  ];
}

function chooseVerifier(models: ReturnType<typeof snapshot>) {
  const decision = decideFallbackSubstitution({
    approved: [preferred, sharedVendor, sameModelAlias, replacement],
    snapshot: models,
    blockedProviders: [],
    blockedModels: [],
    otherReviewerFingerprints: [openai],
  });
  if (decision.outcome !== 'substituted') return { decision, selection: null };
  return {
    decision,
    selection: {
      tier: 'verifier' as const,
      modelIdentity: canonical.get(
        `${decision.selected.modelId}:${decision.selected.modelVersion}`,
      )!,
      providerFingerprint: decision.providerFingerprint,
    },
  };
}

function selectedPair(verifier: IndependentVoteSelection): IndependentVoteSelection[] {
  return [{ tier: 'deep', modelIdentity: 'canonical-deep', providerFingerprint: openai }, verifier];
}

describe('independent dual fallback replay', () => {
  it('revalidates approved verifier candidates and concurrently dispatches the next eligible independent model', async () => {
    const models = snapshot();
    const { decision, selection } = chooseVerifier(models);
    expect(decision).toEqual({
      outcome: 'substituted',
      selected: replacement,
      providerFingerprint: mockProvider,
      rejected: [
        { reference: preferred, reason: 'unavailable' },
        { reference: sharedVendor, reason: 'not_independent' },
        { reference: sameModelAlias, reason: 'not_independent' },
      ],
    });
    expect(selection).not.toBeNull();

    const runOrder = async (first: Tier) => {
      const turns = { deep: deferred<TurnResult>(), verifier: deferred<TurnResult>() };
      const started: Tier[] = [];
      const run = runIndependentDualSmoke({
        document,
        pr,
        select: () => selectedPair(selection!),
        executionMode: 'concurrent',
        completionOrder: [first, first === 'deep' ? 'verifier' : 'deep'],
        turn: ({ tier }) => {
          started.push(tier);
          return turns[tier].promise;
        },
      });
      expect(started).toEqual(['deep', 'verifier']);
      expect(started).toContain('verifier');
      turns[first].resolve({
        finding: `${first} synthetic finding`,
        vote: first === 'deep' ? 'agree' : 'disagree',
      });
      await Promise.resolve();
      const second: Tier = first === 'deep' ? 'verifier' : 'deep';
      turns[second].resolve({
        finding: `${second} synthetic finding`,
        vote: second === 'deep' ? 'agree' : 'disagree',
      });
      return run;
    };

    const deepFirst = await runOrder('deep');
    const verifierFirst = await runOrder('verifier');
    const votes = (result: Awaited<typeof deepFirst>) =>
      result.consensus?.votes
        .map(({ predecessorId, agentId, vote }) => [predecessorId, agentId, vote])
        .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(votes(deepFirst)).toEqual(votes(verifierFirst));
    expect(votes(deepFirst)).toEqual([
      ['deep', 'deep-agent', 'agree'],
      ['verifier', 'verifier-agent', 'disagree'],
    ]);
  });

  it('exhausts candidates that are unavailable, share the deep vendor, or resolve to its canonical model', () => {
    const models = snapshot();
    const decision = decideFallbackSubstitution({
      approved: [preferred, sharedVendor, sameModelAlias],
      snapshot: models,
      blockedProviders: [],
      blockedModels: [],
      otherReviewerFingerprints: [openai],
    });
    expect(decision).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: preferred, reason: 'unavailable' },
        { reference: sharedVendor, reason: 'not_independent' },
        { reference: sameModelAlias, reason: 'not_independent' },
      ],
    });
    const turn = vi.fn();
    expect(() => {
      if (decision.outcome !== 'substituted') throw new Error('No eligible verifier fallback');
    }).toThrow('No eligible verifier fallback');
    expect(turn).not.toHaveBeenCalled();
  });

  it('refuses a fallback that becomes unavailable between selection and dispatch without adding votes', async () => {
    const models = snapshot();
    const { selection } = chooseVerifier(models);
    expect(selection).not.toBeNull();
    const dispatched: Tier[] = [];
    const turn = vi.fn(({ tier }: { tier: Tier }) => {
      const refreshed = chooseVerifier(models);
      if (!refreshed.selection || refreshed.selection.modelIdentity !== selection!.modelIdentity)
        return Promise.reject(new Error('Selected fallback is no longer eligible'));
      dispatched.push(tier);
      if (tier === 'deep') models[4]!.available = false;
      return Promise.resolve({ finding: `${tier} synthetic finding`, vote: 'agree' as const });
    });

    const result = await runIndependentDualSmoke({
      document,
      pr,
      select: () => selectedPair(selection!),
      executionMode: 'concurrent',
      turn,
    });
    expect(dispatched).toEqual(['deep']);
    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
  });
});
