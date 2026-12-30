import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runIndependentDualSmoke } from '../src/dual-preset.js';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierMappingReference,
  type TierReadbackInput,
  type TierReadbackStoreMapping,
  type TrustedTierModel,
} from '../src/tier-readback.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);
const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;
const vendorD = `sha256:${'d'.repeat(64)}`;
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

function setup() {
  const requested: TierMappingReference[] = [
    { id: 'mapping-deep', version: 3, tier: 'deep', poolId: 'pool-deep', poolVersion: 7 },
    {
      id: 'mapping-verifier',
      version: 4,
      tier: 'verifier',
      poolId: 'pool-verifier',
      poolVersion: 9,
    },
  ];
  const stored: TierReadbackStoreMapping[] = [
    {
      id: 'mapping-deep',
      version: 3,
      tierKey: 'deep',
      poolId: 'pool-deep',
      poolVersion: 7,
      members: [
        { modelId: 'deep-primary', modelVersion: 2 },
        { modelId: 'deep-designated', modelVersion: 5 },
      ],
    },
    {
      id: 'mapping-verifier',
      version: 4,
      tierKey: 'verifier',
      poolId: 'pool-verifier',
      poolVersion: 9,
      members: [
        { modelId: 'verifier-primary', modelVersion: 1 },
        { modelId: 'verifier-designated', modelVersion: 6 },
      ],
    },
  ];
  const inventory = new Map<string, TrustedTierModel>([
    [
      tierInventoryKey('deep-primary', 2),
      { modelIdentity: 'model-deep-a', providerFingerprint: vendorA },
    ],
    [
      tierInventoryKey('deep-designated', 5),
      { modelIdentity: 'model-deep-b', providerFingerprint: vendorC },
    ],
    [
      tierInventoryKey('verifier-primary', 1),
      { modelIdentity: 'model-verifier-a', providerFingerprint: vendorB },
    ],
    [
      tierInventoryKey('verifier-designated', 6),
      { modelIdentity: 'model-verifier-b', providerFingerprint: vendorD },
    ],
  ]);
  const input: TierReadbackInput = {
    tenant: 'synthetic-tenant',
    mappings: requested,
    inventory,
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  };
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      stored.find((mapping) => mapping.id === ref.id && mapping.version === ref.version) ?? null,
  );
  return { input, getTierMapping, stored, inventory };
}

function designatedSelections(snapshot: Awaited<ReturnType<typeof validateTierReadback>>) {
  const deep = snapshot.tiers.find((tier) => tier.tier === 'deep');
  const verifier = snapshot.tiers.find((tier) => tier.tier === 'verifier');
  const deepMember = deep?.members.find(
    (member) => member.modelId === 'deep-designated' && member.modelVersion === 5,
  );
  const verifierMember = verifier?.members.find(
    (member) => member.modelId === 'verifier-designated' && member.modelVersion === 6,
  );
  if (!deepMember || !verifierMember) throw new Error('Designated fixture members are missing');
  return [
    {
      tier: 'deep' as const,
      modelIdentity: deepMember.modelIdentity,
      providerFingerprint: deepMember.providerFingerprint,
    },
    {
      tier: 'verifier' as const,
      modelIdentity: verifierMember.modelIdentity,
      providerFingerprint: verifierMember.providerFingerprint,
    },
  ];
}

describe('pinned tier pool dual replay', () => {
  it('hands an exact detached pool readback to concurrent turns and preserves vote attribution in either completion order', async () => {
    const f = setup();
    const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    expect(f.getTierMapping).toHaveBeenNthCalledWith(1, 'synthetic-tenant', {
      id: 'mapping-deep',
      version: 3,
    });
    expect(f.getTierMapping).toHaveBeenNthCalledWith(2, 'synthetic-tenant', {
      id: 'mapping-verifier',
      version: 4,
    });
    expect(
      snapshot.tiers.map(({ tier, mappingVersion, poolId, poolVersion }) => [
        tier,
        mappingVersion,
        poolId,
        poolVersion,
      ]),
    ).toEqual([
      ['deep', 3, 'pool-deep', 7],
      ['verifier', 4, 'pool-verifier', 9],
    ]);
    (f.stored[0]!.members as { modelId: string; modelVersion: number }[])[1] = {
      modelId: 'changed-after-readback',
      modelVersion: 99,
    };
    f.inventory.clear();
    const selections = designatedSelections(snapshot);
    expect(selections.map(({ tier, modelIdentity }) => [tier, modelIdentity])).toEqual([
      ['deep', 'model-deep-b'],
      ['verifier', 'model-verifier-b'],
    ]);

    const replay = async (first: Tier) => {
      const turns = {
        deep: deferred<TurnResult>(),
        verifier: deferred<TurnResult>(),
      };
      const started: Tier[] = [];
      const run = runIndependentDualSmoke({
        document,
        pr,
        select: () => selections,
        executionMode: 'concurrent',
        turn: ({ tier }) => {
          started.push(tier);
          return turns[tier].promise;
        },
        completionOrder: [first, first === 'deep' ? 'verifier' : 'deep'],
      });
      expect(started).toEqual(['deep', 'verifier']);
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
    const deepFirst = await replay('deep');
    const verifierFirst = await replay('verifier');
    const attribution = (result: Awaited<typeof deepFirst>) =>
      result.consensus?.votes
        .map(({ predecessorId, agentId, vote }) => [predecessorId, agentId, vote])
        .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(attribution(deepFirst)).toEqual(attribution(verifierFirst));
    expect(attribution(deepFirst)).toEqual([
      ['deep', 'deep-agent', 'agree'],
      ['verifier', 'verifier-agent', 'disagree'],
    ]);
    expect(deepFirst.consensus?.outcome).toBe('unresolved');
  });

  it('rejects a pool revision mismatch before dispatching either turn', async () => {
    const f = setup();
    f.stored[1] = { ...f.stored[1]!, poolVersion: 10 };
    const turn = vi.fn();
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then((snapshot) =>
        runIndependentDualSmoke({
          document,
          pr,
          select: () => designatedSelections(snapshot),
          turn,
        }),
      ),
    ).rejects.toThrow('Invalid tier mapping readback');
    expect(turn).not.toHaveBeenCalled();
  });

  it.each([
    ['later alias of opposite model', 'model-verifier-a', vendorC],
    ['later candidate sharing verifier vendor', 'model-deep-b', vendorB],
  ])('rejects a %s before dispatching either turn', async (_label, identity, fingerprint) => {
    const f = setup();
    f.inventory.set(tierInventoryKey('deep-designated', 5), {
      modelIdentity: identity!,
      providerFingerprint: fingerprint!,
    });
    const turn = vi.fn();
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then((snapshot) =>
        runIndependentDualSmoke({
          document,
          pr,
          select: () => designatedSelections(snapshot),
          turn,
        }),
      ),
    ).rejects.toThrow('Invalid independent tier pools');
    expect(turn).not.toHaveBeenCalled();
  });
});
