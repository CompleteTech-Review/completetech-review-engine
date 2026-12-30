import { describe, expect, it, vi } from 'vitest';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierReadbackInput,
} from '../src/tier-readback.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

function setup() {
  const mappings = [
    {
      id: 'mapping-deep',
      version: 3,
      tierKey: 'deep',
      poolId: 'pool-deep',
      poolVersion: 7,
      members: [
        { modelId: 'alias-a', modelVersion: 2 },
        { modelId: 'alias-b', modelVersion: 1 },
      ],
    },
    {
      id: 'mapping-check',
      version: 4,
      tierKey: 'check',
      poolId: 'pool-check',
      poolVersion: 9,
      members: [{ modelId: 'alias-c', modelVersion: 5 }],
    },
  ];
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      mappings.find((mapping) => mapping.id === ref.id && mapping.version === ref.version) ?? null,
  );
  const inventory = new Map([
    [
      tierInventoryKey('alias-a', 2),
      { modelIdentity: 'canonical-a', providerFingerprint: vendorA },
    ],
    [
      tierInventoryKey('alias-b', 1),
      { modelIdentity: 'canonical-b', providerFingerprint: vendorC },
    ],
    [
      tierInventoryKey('alias-c', 5),
      { modelIdentity: 'canonical-c', providerFingerprint: vendorB },
    ],
  ]);
  const input: TierReadbackInput = {
    tenant: 'trusted-tenant',
    mappings: [
      { id: 'mapping-deep', version: 3, tier: 'deep', poolId: 'pool-deep', poolVersion: 7 },
      { id: 'mapping-check', version: 4, tier: 'check', poolId: 'pool-check', poolVersion: 9 },
    ],
    inventory,
    vendorPairs: [{ first: 'deep', second: 'check' }],
  };
  return { getTierMapping, input };
}

describe('validateTierReadback', () => {
  it('reads every explicit pin and returns a detached, ordered versioned snapshot', async () => {
    const { getTierMapping, input } = setup();
    const before = JSON.stringify(input.mappings);
    const result = await validateTierReadback(input, { getTierMapping });

    expect(getTierMapping).toHaveBeenNthCalledWith(1, 'trusted-tenant', {
      id: 'mapping-deep',
      version: 3,
    });
    expect(getTierMapping).toHaveBeenNthCalledWith(2, 'trusted-tenant', {
      id: 'mapping-check',
      version: 4,
    });
    expect(result.tiers[0]).toEqual({
      tier: 'deep',
      mappingId: 'mapping-deep',
      mappingVersion: 3,
      poolId: 'pool-deep',
      poolVersion: 7,
      members: [
        {
          modelId: 'alias-a',
          modelVersion: 2,
          modelIdentity: 'canonical-a',
          providerFingerprint: vendorA,
        },
        {
          modelId: 'alias-b',
          modelVersion: 1,
          modelIdentity: 'canonical-b',
          providerFingerprint: vendorC,
        },
      ],
    });
    expect(JSON.stringify(input.mappings)).toBe(before);
    expect(result.tiers).not.toBe(input.mappings);
    expect(Object.isFrozen(result.tiers[0]?.members)).toBe(true);
  });

  it('rejects missing versions and tier or pool version drift', async () => {
    const first = setup();
    first.getTierMapping.mockResolvedValueOnce(null);
    await expect(
      validateTierReadback(first.input, { getTierMapping: first.getTierMapping }),
    ).rejects.toThrow();

    for (const pins of [
      { tier: 'other', poolId: 'pool-deep', poolVersion: 7 },
      { tier: 'deep', poolId: 'pool-other', poolVersion: 7 },
      { tier: 'deep', poolId: 'pool-deep', poolVersion: 8 },
    ]) {
      const { getTierMapping, input } = setup();
      const altered: TierReadbackInput = {
        ...input,
        mappings: [{ ...input.mappings[0]!, ...pins }, input.mappings[1]!],
      };
      await expect(validateTierReadback(altered, { getTierMapping })).rejects.toThrow();
    }
  });

  it('rejects duplicate and unresolved membership', async () => {
    const duplicate = setup();
    duplicate.getTierMapping.mockImplementation(async (_tenant, ref) => ({
      id: ref.id,
      version: ref.version,
      tierKey: 'deep',
      poolId: 'pool-deep',
      poolVersion: 7,
      members: [
        { modelId: 'alias-a', modelVersion: 2 },
        { modelId: 'alias-a', modelVersion: 2 },
      ],
    }));
    await expect(
      validateTierReadback(duplicate.input, { getTierMapping: duplicate.getTierMapping }),
    ).rejects.toThrow();

    const unresolved = setup();
    (
      unresolved.input.inventory as Map<
        string,
        { modelIdentity: string; providerFingerprint: string }
      >
    ).delete(tierInventoryKey('alias-a', 2));
    await expect(
      validateTierReadback(unresolved.input, { getTierMapping: unresolved.getTierMapping }),
    ).rejects.toThrow();

    const empty = setup();
    empty.getTierMapping.mockResolvedValueOnce({
      id: 'mapping-deep',
      version: 3,
      tierKey: 'deep',
      poolId: 'pool-deep',
      poolVersion: 7,
      members: [],
    });
    await expect(
      validateTierReadback(empty.input, { getTierMapping: empty.getTierMapping }),
    ).rejects.toThrow();
  });

  it('rejects duplicate requested tier labels and mapping references before reading', async () => {
    const { getTierMapping, input } = setup();
    const duplicateTier: TierReadbackInput = {
      ...input,
      mappings: [input.mappings[0]!, { ...input.mappings[1]!, tier: 'deep' }],
    };
    await expect(validateTierReadback(duplicateTier, { getTierMapping })).rejects.toThrow();
    expect(getTierMapping).not.toHaveBeenCalled();

    const duplicateRef: TierReadbackInput = {
      ...input,
      mappings: [input.mappings[0]!, { ...input.mappings[1]!, id: 'mapping-deep', version: 3 }],
    };
    await expect(validateTierReadback(duplicateRef, { getTierMapping })).rejects.toThrow();
  });

  it('detects canonical identity collisions across different model references', async () => {
    const { getTierMapping, input } = setup();
    (input.inventory as Map<string, { modelIdentity: string; providerFingerprint: string }>).set(
      tierInventoryKey('alias-c', 5),
      {
        modelIdentity: 'canonical-a',
        providerFingerprint: vendorB,
      },
    );
    await expect(validateTierReadback(input, { getTierMapping })).rejects.toThrow();
  });

  it('detects a required vendor collision in a later member', async () => {
    const { getTierMapping, input } = setup();
    (input.inventory as Map<string, { modelIdentity: string; providerFingerprint: string }>).set(
      tierInventoryKey('alias-b', 1),
      {
        modelIdentity: 'canonical-b',
        providerFingerprint: vendorB,
      },
    );
    await expect(validateTierReadback(input, { getTierMapping })).rejects.toThrow();
  });
});
