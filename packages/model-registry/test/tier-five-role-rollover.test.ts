import { describe, expect, it, vi } from 'vitest';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierMappingReference,
  type TierReadbackInput,
  type TierReadbackStoreMapping,
  type TrustedTierModel,
} from '../src/tier-readback.js';
import {
  validatePinnedTierCapabilities,
  type PinnedTierCapabilitiesInput,
  type TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';

const tiers = ['router', 'standard', 'deep', 'verifier', 'remediation'] as const;
type Tier = (typeof tiers)[number];
const vendor = (letter: string) => `sha256:${letter.repeat(64)}`;

interface Revision {
  mapping: TierMappingReference;
  stored: TierReadbackStoreMapping;
}

function member(modelId: string, modelVersion: number) {
  return { modelId, modelVersion };
}

function revision(
  tier: Tier,
  version: number,
  poolVersion: number,
  members: ReturnType<typeof member>[],
): Revision {
  const mapping: TierMappingReference = {
    id: `${tier}-mapping`,
    version,
    tier,
    poolId: `${tier}-pool`,
    poolVersion,
  };
  return {
    mapping,
    stored: {
      id: mapping.id,
      version,
      tierKey: tier,
      poolId: mapping.poolId,
      poolVersion,
      members,
    },
  };
}

function fixture() {
  const old: Revision[] = [
    revision('router', 1, 10, [member('shared-model', 1), member('router-fallback', 1)]),
    revision('standard', 1, 10, [member('standard-model', 1), member('standard-fallback', 1)]),
    revision('deep', 1, 10, [member('deep-model', 1), member('deep-fallback', 1)]),
    revision('verifier', 1, 10, [member('verifier-model', 1)]),
    revision('remediation', 1, 10, [member('remediation-model', 1)]),
  ];
  const current: Revision[] = [
    revision('router', 2, 11, [member('shared-model', 2), member('router-fallback', 1)]),
    // The old fallback is still referenced by this tier after its pool revision changes.
    revision('standard', 2, 11, [member('standard-model', 2), member('deep-fallback', 1)]),
    revision('deep', 2, 11, [member('deep-model', 2)]),
    revision('verifier', 2, 11, [member('verifier-model', 2)]),
    revision('remediation', 2, 11, [member('remediation-model', 2)]),
  ];
  const records = new Map<string, TrustedTierModel>();
  const addRecord = (modelId: string, modelVersion: number, letter: string) => {
    records.set(tierInventoryKey(modelId, modelVersion), {
      modelIdentity: `${modelId}-identity-v${modelVersion}`,
      providerFingerprint: vendor(letter),
    });
  };
  const allMembers = [...old, ...current].flatMap(({ stored }) => stored.members);
  for (const [index, item] of allMembers.entries()) {
    const key = tierInventoryKey(item.modelId, item.modelVersion);
    if (!records.has(key)) addRecord(item.modelId, item.modelVersion, index.toString(16).slice(-1));
  }
  // Each revision of this model has a distinct identity and provider fingerprint.
  records.set(tierInventoryKey('shared-model', 1), {
    modelIdentity: 'shared-model-identity-v1',
    providerFingerprint: vendor('e'),
  });
  records.set(tierInventoryKey('shared-model', 2), {
    modelIdentity: 'shared-model-identity-v2',
    providerFingerprint: vendor('f'),
  });
  const storeRows = [...old, ...current];
  const getTierMapping = vi.fn(
    async (_tenant: string, pin: { id: string; version: number }) =>
      storeRows.find(({ stored }) => stored.id === pin.id && stored.version === pin.version)
        ?.stored ?? null,
  );
  const inputFor = (rows: Revision[], inventory = records): TierReadbackInput => ({
    tenant: 'synthetic-tenant',
    mappings: rows.map(({ mapping }) => mapping),
    inventory,
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  });
  const aliases = new Map<string, TrustedPinnedTierAlias>();
  for (const [key, trusted] of records) {
    const [modelId, modelVersion] = JSON.parse(key) as [string, number];
    aliases.set(key, {
      alias: `${modelId}-v${modelVersion}`,
      ...trusted,
      capabilities: { streaming: true, structuredOutput: true },
    });
  }
  const capabilityInput = (
    readback: Awaited<ReturnType<typeof validateTierReadback>>,
  ): PinnedTierCapabilitiesInput => ({
    readback,
    aliases,
    requirements: tiers.map((tier) => ({ tier, capabilities: ['streaming'] })),
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  });
  return { old, current, records, getTierMapping, inputFor, aliases, capabilityInput };
}

describe('five tier mapping revision rollover', () => {
  it('replays both complete revisions with exact pins and keeps the old roster resolvable', async () => {
    const f = fixture();
    const oldSnapshot = await validateTierReadback(f.inputFor(f.old), {
      getTierMapping: f.getTierMapping,
    });
    const currentSnapshot = await validateTierReadback(f.inputFor(f.current), {
      getTierMapping: f.getTierMapping,
    });
    const oldValidated = validatePinnedTierCapabilities(f.capabilityInput(oldSnapshot));
    const currentValidated = validatePinnedTierCapabilities(f.capabilityInput(currentSnapshot));

    expect(oldSnapshot.tiers.map(({ tier }) => tier)).toEqual(tiers);
    expect(currentSnapshot.tiers.map(({ tier }) => tier)).toEqual(tiers);
    expect(oldValidated.tiers.map(({ tier }) => tier)).toEqual(tiers);
    expect(currentValidated.tiers.map(({ tier }) => tier)).toEqual(tiers);
    expect(oldSnapshot.tiers.find(({ tier }) => tier === 'router')?.members[0]).toMatchObject({
      modelId: 'shared-model',
      modelVersion: 1,
      modelIdentity: 'shared-model-identity-v1',
      providerFingerprint: vendor('e'),
    });
    expect(currentSnapshot.tiers.find(({ tier }) => tier === 'router')?.members[0]).toMatchObject({
      modelId: 'shared-model',
      modelVersion: 2,
      modelIdentity: 'shared-model-identity-v2',
      providerFingerprint: vendor('f'),
    });
    expect(currentSnapshot.tiers.find(({ tier }) => tier === 'standard')?.members[1]).toMatchObject(
      {
        modelId: 'deep-fallback',
        modelVersion: 1,
      },
    );
    expect(f.getTierMapping.mock.calls).toEqual(
      [...f.old, ...f.current].map(({ mapping }) => [
        'synthetic-tenant',
        { id: mapping.id, version: mapping.version },
      ]),
    );
  });

  it('rejects missing historical inventory and old-version identity, vendor, or capability data', async () => {
    const f = fixture();
    const withoutOldModel = new Map(f.records);
    withoutOldModel.delete(tierInventoryKey('shared-model', 1));
    await expect(
      validateTierReadback(f.inputFor(f.old, withoutOldModel), {
        getTierMapping: f.getTierMapping,
      }),
    ).rejects.toThrow('Invalid tier mapping readback');

    const currentSnapshot = await validateTierReadback(f.inputFor(f.current), {
      getTierMapping: f.getTierMapping,
    });
    const oldAlias = f.aliases.get(tierInventoryKey('shared-model', 1))!;
    const currentAlias = f.aliases.get(tierInventoryKey('shared-model', 2))!;
    for (const [borrowed, message] of [
      [{ ...oldAlias, alias: currentAlias.alias }, /identity mismatch for shared-model@2/i],
      [
        { ...currentAlias, providerFingerprint: oldAlias.providerFingerprint },
        /fingerprint mismatch for shared-model@2/i,
      ],
      [
        { ...currentAlias, capabilities: { streaming: false, structuredOutput: false } },
        /Model shared-model@2 lacks capability streaming/i,
      ],
    ] as const) {
      const altered = new Map(f.aliases);
      altered.set(tierInventoryKey('shared-model', 2), borrowed);
      expect(() =>
        validatePinnedTierCapabilities({ ...f.capabilityInput(currentSnapshot), aliases: altered }),
      ).toThrow(message);
    }
  });

  it('rejects a deep fallback that violates deep and verifier independence', async () => {
    const f = fixture();
    const broken = f.current.map((row) => ({ ...row, stored: { ...row.stored } }));
    const deep = broken.find(({ mapping }) => mapping.tier === 'deep')!;
    const verifier = broken.find(({ mapping }) => mapping.tier === 'verifier')!;
    deep.stored = {
      ...deep.stored,
      members: [...deep.stored.members, member('verifier-model', 2)],
    };
    const withSharedFallback = f.inputFor(broken);
    await expect(
      validateTierReadback(withSharedFallback, {
        getTierMapping: async (_tenant, pin) =>
          broken.find(({ stored }) => stored.id === pin.id && stored.version === pin.version)
            ?.stored ?? null,
      }),
    ).rejects.toThrow('Invalid independent tier pools');
    expect(verifier.stored.members).toContainEqual(member('verifier-model', 2));
  });
});
