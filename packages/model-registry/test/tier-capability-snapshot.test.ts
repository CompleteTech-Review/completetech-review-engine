import { describe, expect, it, vi } from 'vitest';
import {
  tierInventoryKey,
  type TierMappingReference,
  type TierReadbackStoreMapping,
  type TrustedTierModel,
} from '../src/tier-readback.js';
import {
  validateTierCapabilitySnapshot,
  type TierCapabilitySnapshotInput,
} from '../src/tier-capability-snapshot.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;
const vendorD = `sha256:${'d'.repeat(64)}`;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setup() {
  const mappings: TierMappingReference[] = [
    { id: 'deep-map', version: 1, tier: 'deep', poolId: 'deep-pool', poolVersion: 2 },
    { id: 'verify-map', version: 1, tier: 'verifier', poolId: 'verify-pool', poolVersion: 3 },
  ];
  const stored: TierReadbackStoreMapping[] = [
    {
      id: 'deep-map',
      version: 1,
      tierKey: 'deep',
      poolId: 'deep-pool',
      poolVersion: 2,
      members: [
        { modelId: 'deep-main', modelVersion: 1 },
        { modelId: 'deep-later', modelVersion: 2 },
      ],
    },
    {
      id: 'verify-map',
      version: 1,
      tierKey: 'verifier',
      poolId: 'verify-pool',
      poolVersion: 3,
      members: [
        { modelId: 'verify-main', modelVersion: 1 },
        { modelId: 'verify-later', modelVersion: 2 },
      ],
    },
  ];
  const inventory = new Map<string, TrustedTierModel>([
    [
      tierInventoryKey('deep-main', 1),
      { modelIdentity: 'model-deep-main', providerFingerprint: vendorA },
    ],
    [
      tierInventoryKey('deep-later', 2),
      { modelIdentity: 'model-deep-later', providerFingerprint: vendorC },
    ],
    [
      tierInventoryKey('verify-main', 1),
      { modelIdentity: 'model-verify-main', providerFingerprint: vendorB },
    ],
    [
      tierInventoryKey('verify-later', 2),
      { modelIdentity: 'model-verify-later', providerFingerprint: vendorD },
    ],
  ]);
  const aliases = new Map([
    [
      tierInventoryKey('deep-main', 1),
      {
        alias: 'deep/main',
        modelIdentity: 'model-deep-main',
        providerFingerprint: vendorA,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey('deep-later', 2),
      {
        alias: 'deep/later',
        modelIdentity: 'model-deep-later',
        providerFingerprint: vendorC,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey('verify-main', 1),
      {
        alias: 'verify/main',
        modelIdentity: 'model-verify-main',
        providerFingerprint: vendorB,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey('verify-later', 2),
      {
        alias: 'verify/later',
        modelIdentity: 'model-verify-later',
        providerFingerprint: vendorD,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
  ]);
  const requirements: TierCapabilitySnapshotInput['requirements'][number][] = [
    { tier: 'deep', capabilities: ['streaming'] },
    { tier: 'verifier', capabilities: ['streaming'] },
  ];
  const input: TierCapabilitySnapshotInput = {
    tenant: 'tenant-a',
    mappings,
    inventory,
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
    aliases,
    requirements,
  };
  const firstRead = deferred<void>();
  const continueRead = deferred<void>();
  const getTierMapping = vi.fn(async (_tenant: string, ref: { id: string; version: number }) => {
    if (ref.id === 'deep-map') {
      firstRead.resolve();
      await continueRead.promise;
    }
    return stored.find((mapping) => mapping.id === ref.id) ?? null;
  });
  return {
    input,
    aliases,
    requirements,
    stored,
    inventory,
    firstRead,
    continueRead,
    getTierMapping,
  };
}

describe('tier capability snapshot', () => {
  it.each([
    'alias',
    'capability',
    'tier requirement',
    'fallback identity',
    'independence requirement',
  ] as const)(
    'keeps the captured %s and exact readback stable across a paused store read',
    async (field) => {
      const f = setup();
      const pending = validateTierCapabilitySnapshot(f.input, { getTierMapping: f.getTierMapping });
      await f.firstRead.promise;
      if (field === 'alias') {
        f.aliases.set(tierInventoryKey('deep-main', 1), {
          ...f.aliases.get(tierInventoryKey('deep-main', 1))!,
          alias: 'replaced/main',
        });
      } else if (field === 'capability') {
        f.aliases.set(tierInventoryKey('deep-main', 1), {
          ...f.aliases.get(tierInventoryKey('deep-main', 1))!,
          capabilities: { streaming: false, structuredOutput: true },
        });
      } else if (field === 'tier requirement') {
        f.requirements[0] = { tier: 'missing-tier', capabilities: ['streaming'] };
      } else if (field === 'fallback identity') {
        f.inventory.set(tierInventoryKey('deep-later', 2), {
          modelIdentity: 'model-verify-main',
          providerFingerprint: vendorC,
        });
      } else {
        (f.input.vendorPairs as { first: string; second: string }[])[0]!.second = 'deep';
      }
      f.continueRead.resolve();
      const result = await pending;
      expect(result.readback.tiers[0]?.members.map(({ modelId }) => modelId)).toEqual([
        'deep-main',
        'deep-later',
      ]);
      expect(result.capabilities.tiers[0]).toEqual({
        tier: 'deep',
        primary: 'deep/main',
        fallbacks: ['deep/later'],
      });
      expect(Object.isFrozen(result)).toBe(true);
    },
  );

  it('rejects a captured fallback identity reused across tiers even when vendors differ', async () => {
    const f = setup();
    f.inventory.set(tierInventoryKey('deep-later', 2), {
      modelIdentity: 'model-verify-later',
      providerFingerprint: vendorC,
    });
    f.aliases.set(tierInventoryKey('deep-later', 2), {
      ...f.aliases.get(tierInventoryKey('deep-later', 2))!,
      modelIdentity: 'model-verify-later',
    });
    const pending = validateTierCapabilitySnapshot(f.input, { getTierMapping: f.getTierMapping });
    await f.firstRead.promise;
    f.inventory.set(tierInventoryKey('deep-later', 2), {
      modelIdentity: 'different-model',
      providerFingerprint: vendorC,
    });
    f.continueRead.resolve();
    await expect(pending).rejects.toThrow();
  });

  it('does not let later valid aliases repair an initially invalid capability combination', async () => {
    const f = setup();
    f.aliases.set(tierInventoryKey('deep-main', 1), {
      ...f.aliases.get(tierInventoryKey('deep-main', 1))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    const pending = validateTierCapabilitySnapshot(f.input, { getTierMapping: f.getTierMapping });
    await f.firstRead.promise;
    f.aliases.set(tierInventoryKey('deep-main', 1), {
      ...f.aliases.get(tierInventoryKey('deep-main', 1))!,
      capabilities: { streaming: true, structuredOutput: true },
    });
    f.continueRead.resolve();
    await expect(pending).rejects.toThrow();
  });

  it.each(['alias', 'fallback identity', 'tier requirement', 'independence requirement'] as const)(
    'does not let a later valid %s repair an initially invalid snapshot',
    async (field) => {
      const f = setup();
      if (field === 'alias') {
        f.aliases.set(tierInventoryKey('deep-main', 1), {
          ...f.aliases.get(tierInventoryKey('deep-main', 1))!,
          modelIdentity: 'wrong-identity',
        });
      } else if (field === 'fallback identity') {
        f.inventory.set(tierInventoryKey('deep-later', 2), {
          modelIdentity: 'model-verify-later',
          providerFingerprint: vendorC,
        });
        f.aliases.set(tierInventoryKey('deep-later', 2), {
          ...f.aliases.get(tierInventoryKey('deep-later', 2))!,
          modelIdentity: 'model-verify-later',
        });
      } else if (field === 'tier requirement') {
        f.requirements[0] = { tier: 'missing-tier', capabilities: ['streaming'] };
      } else {
        (f.input.vendorPairs as { first: string; second: string }[])[0]!.second = 'deep';
      }
      const pending = validateTierCapabilitySnapshot(f.input, { getTierMapping: f.getTierMapping });
      await f.firstRead.promise;
      if (field === 'alias') {
        f.aliases.set(tierInventoryKey('deep-main', 1), {
          ...f.aliases.get(tierInventoryKey('deep-main', 1))!,
          modelIdentity: 'model-deep-main',
        });
      } else if (field === 'fallback identity') {
        f.inventory.set(tierInventoryKey('deep-later', 2), {
          modelIdentity: 'model-deep-later',
          providerFingerprint: vendorC,
        });
      } else if (field === 'tier requirement') {
        f.requirements[0] = { tier: 'deep', capabilities: ['streaming'] };
      } else {
        (f.input.vendorPairs as { first: string; second: string }[])[0]!.second = 'verifier';
      }
      f.continueRead.resolve();
      await expect(pending).rejects.toThrow();
    },
  );
});
