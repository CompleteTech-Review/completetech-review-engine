import { describe, expect, it } from 'vitest';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierReadbackInput,
  type TierReadbackStoreMapping,
} from '../src/tier-readback.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

function baseInput(): TierReadbackInput {
  return {
    tenant: 'tenant',
    mappings: [
      { id: 'deep-map', version: 1, tier: 'deep', poolId: 'deep-pool', poolVersion: 1 },
      {
        id: 'verifier-map',
        version: 1,
        tier: 'verifier',
        poolId: 'verifier-pool',
        poolVersion: 1,
      },
    ],
    inventory: new Map([
      [tierInventoryKey('deep-a', 1), { modelIdentity: 'deep-a', providerFingerprint: vendorA }],
      [tierInventoryKey('deep-b', 1), { modelIdentity: 'deep-b', providerFingerprint: vendorB }],
      [
        tierInventoryKey('verifier-c', 1),
        { modelIdentity: 'verifier-c', providerFingerprint: vendorC },
      ],
      [tierInventoryKey('other', 2), { modelIdentity: 'other', providerFingerprint: vendorC }],
    ]),
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  };
}

function mapping(
  id: string,
  tierKey: string,
  poolId: string,
  members: TierReadbackStoreMapping['members'],
): TierReadbackStoreMapping {
  return { id, version: 1, tierKey, poolId, poolVersion: 1, members };
}

async function run(
  input: TierReadbackInput,
  deepMembers: TierReadbackStoreMapping['members'],
  verifierMembers: TierReadbackStoreMapping['members'] = [
    { modelId: 'verifier-c', modelVersion: 1 },
  ],
) {
  return validateTierReadback(input, {
    async getTierMapping(_tenant, reference) {
      return reference.id === 'deep-map'
        ? mapping('deep-map', 'deep', 'deep-pool', deepMembers)
        : mapping('verifier-map', 'verifier', 'verifier-pool', verifierMembers);
    },
  });
}

describe('tier store member capture', () => {
  it('uses one captured model ID and version for lookup and the frozen snapshot', async () => {
    const input = baseInput();
    let idReads = 0;
    let versionReads = 0;
    const member = Object.defineProperties(
      {},
      {
        modelId: { get: () => (++idReads === 1 ? 'deep-a' : 'other') },
        modelVersion: { get: () => (++versionReads === 1 ? 1 : 2) },
      },
    ) as TierReadbackStoreMapping['members'][number];

    const result = await run(input, [member]);

    expect(idReads).toBe(1);
    expect(versionReads).toBe(1);
    expect(result.tiers[0]?.members).toEqual([
      {
        modelId: 'deep-a',
        modelVersion: 1,
        modelIdentity: 'deep-a',
        providerFingerprint: vendorA,
      },
    ]);
    expect(Object.isFrozen(result.tiers[0]?.members[0])).toBe(true);
  });

  it('ignores an alternate iterator and captures only the validated indexed members', async () => {
    const members: { modelId: string; modelVersion: number }[] = [
      { modelId: 'deep-a', modelVersion: 1 },
    ];
    Object.defineProperty(members, Symbol.iterator, {
      value: function* () {
        yield { modelId: 'deep-a', modelVersion: 1 };
        yield { modelId: 'other', modelVersion: 2 };
      },
    });

    const result = await run(baseInput(), members);
    expect(result.tiers[0]?.members.map(({ modelId }) => modelId)).toEqual(['deep-a']);
  });

  it('rejects sparse and oversized member inventories', async () => {
    const sparse = new Array<{ modelId: string; modelVersion: number }>(2);
    sparse[1] = { modelId: 'deep-a', modelVersion: 1 };
    await expect(run(baseInput(), sparse)).rejects.toThrow('Invalid tier mapping readback');

    const oversized = Array.from({ length: 129 }, () => ({ modelId: 'deep-a', modelVersion: 1 }));
    await expect(run(baseInput(), oversized)).rejects.toThrow('Invalid tier mapping readback');
  });

  it('rejects duplicate exact pairs even when member getters change', async () => {
    const input = baseInput();
    let reads = 0;
    const changing = Object.defineProperties(
      {},
      {
        modelId: { get: () => (++reads % 2 ? 'deep-a' : 'deep-b') },
        modelVersion: { get: () => 1 },
      },
    ) as TierReadbackStoreMapping['members'][number];
    await expect(run(input, [changing, { modelId: 'deep-a', modelVersion: 1 }])).rejects.toThrow(
      'Invalid tier mapping readback',
    );
    expect(reads).toBe(1);
  });

  it('rejects two aliases of one reviewer across deep and verifier pools', async () => {
    const base = baseInput();
    const inventory = new Map(base.inventory);
    inventory.set(tierInventoryKey('verifier-alias', 3), {
      modelIdentity: 'deep-a',
      providerFingerprint: vendorC,
    });
    const input: TierReadbackInput = {
      ...base,
      inventory,
    };
    await expect(
      run(
        input,
        [{ modelId: 'deep-a', modelVersion: 1 }],
        [{ modelId: 'verifier-alias', modelVersion: 3 }],
      ),
    ).rejects.toThrow('Invalid independent tier pools');
  });

  it('retains valid ordered members in both pools', async () => {
    const result = await run(baseInput(), [
      { modelId: 'deep-a', modelVersion: 1 },
      { modelId: 'deep-b', modelVersion: 1 },
    ]);
    expect(result.tiers.map(({ tier }) => tier)).toEqual(['deep', 'verifier']);
    expect(result.tiers[0]?.members.map(({ modelId }) => modelId)).toEqual(['deep-a', 'deep-b']);
    expect(result.tiers[1]?.members.map(({ modelId }) => modelId)).toEqual(['verifier-c']);
  });
});
