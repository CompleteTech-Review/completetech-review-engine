import { describe, expect, it, vi } from 'vitest';
import { type IndependentVendorPair } from '../src/independence.js';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierReadbackInput,
  type TierReadbackStoreMapping,
  type TrustedTierModel,
} from '../src/tier-readback.js';

type MutableVendorPair = { first: string; second: string };
type MutableMappingReference = {
  id: string;
  version: number;
  tier: string;
  poolId: string;
  poolVersion: number;
};
type MutableTrustedModel = {
  modelIdentity: string;
  providerFingerprint: string;
};

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFixture() {
  const mappings: MutableMappingReference[] = [
    { id: 'mapping-deep', version: 3, tier: 'deep', poolId: 'pool-deep', poolVersion: 7 },
    { id: 'mapping-check', version: 4, tier: 'check', poolId: 'pool-check', poolVersion: 9 },
  ];
  const deepModel: MutableTrustedModel = {
    modelIdentity: 'canonical-a',
    providerFingerprint: vendorA,
  };
  const deepFallbackModel: MutableTrustedModel = {
    modelIdentity: 'canonical-b',
    providerFingerprint: vendorC,
  };
  const checkModel: MutableTrustedModel = {
    modelIdentity: 'canonical-c',
    providerFingerprint: vendorB,
  };
  const inventory = new Map<string, TrustedTierModel>([
    [tierInventoryKey('alias-a', 2), deepModel],
    [tierInventoryKey('alias-b', 1), deepFallbackModel],
    [tierInventoryKey('alias-c', 5), checkModel],
  ]);
  const vendorPairs: MutableVendorPair[] = [{ first: 'deep', second: 'check' }];
  const input: {
    tenant: string;
    mappings: MutableMappingReference[];
    inventory: Map<string, TrustedTierModel>;
    vendorPairs: MutableVendorPair[];
  } = {
    tenant: 'trusted-tenant',
    mappings,
    inventory,
    vendorPairs,
  };

  const storedMappings: TierReadbackStoreMapping[] = [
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

  const firstReadStarted = deferred<void>();
  const firstReadGate = deferred<TierReadbackStoreMapping | null>();
  const secondReadStarted = deferred<void>();
  const secondReadGate = deferred<TierReadbackStoreMapping | null>();

  const getTierMapping = vi.fn(
    (_tenant: string, _reference: { readonly id: string; readonly version: number }) => {
      if (getTierMapping.mock.calls.length === 1) {
        firstReadStarted.resolve();
        return firstReadGate.promise;
      }
      secondReadStarted.resolve();
      return secondReadGate.promise;
    },
  );

  return {
    input,
    deepModel,
    deepFallbackModel,
    checkModel,
    storedMappings,
    firstReadStarted,
    firstReadGate,
    secondReadStarted,
    secondReadGate,
    getTierMapping,
  };
}

describe('validateTierReadback request pinning', () => {
  it('captures tenant, mapping pins, inventory and vendorPairs before the first read', async () => {
    const f = makeFixture();
    const run = validateTierReadback(f.input, { getTierMapping: f.getTierMapping });

    await f.firstReadStarted.promise;

    // Mutate every caller-owned top-level and nested field while the first read is in flight.
    f.input.tenant = 'other-tenant';
    f.input.mappings[1]!.id = 'mapping-mutated';
    f.input.mappings[1]!.version = 99;
    f.input.mappings[1]!.tier = 'mutated-tier';
    f.input.mappings[1]!.poolId = 'pool-mutated';
    f.input.mappings[1]!.poolVersion = 999;
    f.input.mappings.push({
      id: 'mapping-extra',
      version: 1,
      tier: 'extra',
      poolId: 'pool-extra',
      poolVersion: 1,
    });
    f.input.vendorPairs[0]!.first = 'other-a';
    f.input.vendorPairs[0]!.second = 'other-b';
    f.input.vendorPairs.length = 0;
    f.deepModel.modelIdentity = 'mutated-identity-a';
    f.deepModel.providerFingerprint = vendorB;
    f.deepFallbackModel.modelIdentity = 'mutated-identity-b';
    f.checkModel.modelIdentity = 'mutated-identity-c';
    f.checkModel.providerFingerprint = vendorA;
    f.input.inventory.clear();

    f.firstReadGate.resolve(f.storedMappings[0]!);
    await f.secondReadStarted.promise;
    f.secondReadGate.resolve(f.storedMappings[1]!);

    const snapshot = await run;

    expect(f.getTierMapping).toHaveBeenCalledTimes(2);
    expect(f.getTierMapping).toHaveBeenNthCalledWith(1, 'trusted-tenant', {
      id: 'mapping-deep',
      version: 3,
    });
    expect(f.getTierMapping).toHaveBeenNthCalledWith(2, 'trusted-tenant', {
      id: 'mapping-check',
      version: 4,
    });
    expect(snapshot).toEqual({
      tenant: 'trusted-tenant',
      tiers: [
        {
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
        },
        {
          tier: 'check',
          mappingId: 'mapping-check',
          mappingVersion: 4,
          poolId: 'pool-check',
          poolVersion: 9,
          members: [
            {
              modelId: 'alias-c',
              modelVersion: 5,
              modelIdentity: 'canonical-c',
              providerFingerprint: vendorB,
            },
          ],
        },
      ],
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.tiers)).toBe(true);
    expect(Object.isFrozen(snapshot.tiers[0]?.members)).toBe(true);
    expect(Object.isFrozen(snapshot.tiers[1]?.members[0])).toBe(true);
  });

  it('still rejects a genuine vendor collision even when the required pair is removed between reads', async () => {
    const f = makeFixture();
    // Genuine collision: check tier shares vendorA with deep tier's first member.
    f.checkModel.providerFingerprint = vendorA;

    const run = validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    await f.firstReadStarted.promise;

    f.input.vendorPairs.pop();
    f.input.inventory.set(tierInventoryKey('alias-c', 5), {
      modelIdentity: 'canonical-c',
      providerFingerprint: vendorB,
    });

    f.firstReadGate.resolve(f.storedMappings[0]!);
    await f.secondReadStarted.promise;
    f.secondReadGate.resolve(f.storedMappings[1]!);

    await expect(run).rejects.toThrow('Invalid independent tier pools');
  });

  it('still rejects a genuine model identity collision even when the caller replaces the identity between reads', async () => {
    const f = makeFixture();
    // Genuine collision: check tier shares canonical-a with deep tier's first member.
    f.checkModel.modelIdentity = 'canonical-a';

    const run = validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    await f.firstReadStarted.promise;

    f.checkModel.modelIdentity = 'canonical-c';

    f.firstReadGate.resolve(f.storedMappings[0]!);
    await f.secondReadStarted.promise;
    f.secondReadGate.resolve(f.storedMappings[1]!);

    await expect(run).rejects.toThrow('Invalid independent tier pools');
  });

  it('rejects a later pool version drift using the captured pin even if the caller updates the original pin', async () => {
    const f = makeFixture();
    const run = validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    await f.firstReadStarted.promise;

    // Caller tries to rewrite the second mapping pin to match the drifted store record.
    f.input.mappings[1]!.poolVersion = 10;

    f.firstReadGate.resolve(f.storedMappings[0]!);
    await f.secondReadStarted.promise;
    f.secondReadGate.resolve({ ...f.storedMappings[1]!, poolVersion: 10 });

    await expect(run).rejects.toThrow('Invalid tier mapping readback');
  });

  it('propagates store errors unchanged without masking them', async () => {
    const f = makeFixture();
    const storeError = new Error('store unavailable');
    const run = validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    await f.firstReadStarted.promise;

    f.firstReadGate.reject(storeError);

    await expect(run).rejects.toBe(storeError);
    expect(f.getTierMapping).toHaveBeenCalledTimes(1);
  });

  it('still preserves existing validation semantics for invalid vendorPairs', async () => {
    const f = makeFixture();
    const invalidInput: TierReadbackInput = {
      ...f.input,
      vendorPairs: [{ first: 'deep', second: 'deep' } as IndependentVendorPair],
    };
    const run = validateTierReadback(invalidInput, { getTierMapping: f.getTierMapping });
    await f.firstReadStarted.promise;
    f.firstReadGate.resolve(f.storedMappings[0]!);
    await f.secondReadStarted.promise;
    f.secondReadGate.resolve(f.storedMappings[1]!);

    await expect(run).rejects.toThrow('Invalid independent tier pools');
  });
});
