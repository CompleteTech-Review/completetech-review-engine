import { describe, expect, it } from 'vitest';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';
import {
  validatePinnedTierCapabilities,
  type PinnedTierCapabilitiesInput,
  type TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;

function setup(): PinnedTierCapabilitiesInput {
  const definitions = [
    { tier: 'deep', member: 'deep-v1', version: 2, identity: 'canonical-deep', vendor: vendorA },
    { tier: 'deep', member: 'deep-v2', version: 3, identity: 'canonical-deep-v2', vendor: vendorA },
    {
      tier: 'review',
      member: 'review-v1',
      version: 1,
      identity: 'canonical-review',
      vendor: vendorB,
    },
  ];
  const readback: TierReadbackSnapshot = {
    tenant: 'trusted-tenant',
    tiers: [
      {
        tier: 'deep',
        mappingId: 'deep-map',
        mappingVersion: 1,
        poolId: 'deep-pool',
        poolVersion: 4,
        members: definitions.slice(0, 2).map((entry) => ({
          modelId: entry.member,
          modelVersion: entry.version,
          modelIdentity: entry.identity,
          providerFingerprint: entry.vendor,
        })),
      },
      {
        tier: 'review',
        mappingId: 'review-map',
        mappingVersion: 2,
        poolId: 'review-pool',
        poolVersion: 7,
        members: definitions.slice(2).map((entry) => ({
          modelId: entry.member,
          modelVersion: entry.version,
          modelIdentity: entry.identity,
          providerFingerprint: entry.vendor,
        })),
      },
    ],
  };
  const aliases = new Map<string, TrustedPinnedTierAlias>([
    [
      tierInventoryKey('deep-v1', 2),
      {
        alias: 'deep-current',
        modelIdentity: 'canonical-deep',
        providerFingerprint: vendorA,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey('deep-v2', 3),
      {
        alias: 'deep-backup',
        modelIdentity: 'canonical-deep-v2',
        providerFingerprint: vendorA,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
    [
      tierInventoryKey('review-v1', 1),
      {
        alias: 'review-current',
        modelIdentity: 'canonical-review',
        providerFingerprint: vendorB,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ],
  ]);
  return {
    readback,
    aliases,
    requirements: [
      { tier: 'deep', capabilities: ['streaming'] },
      { tier: 'review', capabilities: ['structuredOutput'] },
    ],
    vendorPairs: [{ first: 'deep', second: 'review' }],
  };
}

describe('validatePinnedTierCapabilities', () => {
  it('checks every versioned member, including later fallbacks', () => {
    const base = setup();
    const aliases = new Map(base.aliases);
    aliases.set(tierInventoryKey('deep-v2', 3), {
      ...aliases.get(tierInventoryKey('deep-v2', 3))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    const input = { ...base, aliases };
    expect(() => validatePinnedTierCapabilities(input)).toThrow(/deep-v2@3.*streaming/);
  });

  it('rejects an alias assigned to two exact revisions', () => {
    const base = setup();
    const aliases = new Map(base.aliases);
    aliases.set(tierInventoryKey('deep-v2', 3), {
      ...aliases.get(tierInventoryKey('deep-v2', 3))!,
      alias: 'deep-current',
    });
    const input = { ...base, aliases };
    expect(() => validatePinnedTierCapabilities(input)).toThrow(
      /Duplicate model alias.*deep-current/,
    );
  });

  it('combines requirements for an alias shared by tiers', () => {
    const original = setup();
    let input: PinnedTierCapabilitiesInput = {
      ...original,
      aliases: new Map(original.aliases),
      requirements: original.requirements,
      readback: original.readback,
    };
    const reviewMember = input.readback.tiers[1]!.members[0]!;
    const readback: TierReadbackSnapshot = {
      ...input.readback,
      tiers: [
        input.readback.tiers[0]!,
        {
          ...input.readback.tiers[1]!,
          members: [input.readback.tiers[0]!.members[0]!, reviewMember],
        },
      ],
    };
    const aliases = new Map(input.aliases);
    input = { ...input, readback, aliases };
    aliases.set(tierInventoryKey('deep-v1', 2), {
      ...aliases.get(tierInventoryKey('deep-v1', 2))!,
      capabilities: { streaming: true, structuredOutput: false },
    });
    const withRequirements: PinnedTierCapabilitiesInput = {
      ...input,
      requirements: [
        { tier: 'deep', capabilities: ['streaming'] },
        { tier: 'review', capabilities: ['structuredOutput'] },
      ],
    };
    expect(() => validatePinnedTierCapabilities(withRequirements)).toThrow(
      /deep-v1@2.*structuredOutput/,
    );
  });

  it('accepts a complete five-tier snapshot and checks alias identity against readback', () => {
    const original = setup();
    const tiers = ['plan', 'build', 'test', 'review', 'ship'];
    const aliases = new Map<string, TrustedPinnedTierAlias>();
    const fiveTierReadback: TierReadbackSnapshot = {
      tenant: original.readback.tenant,
      tiers: tiers.map((tier, index) => {
        const member = {
          modelId: `${tier}-model`,
          modelVersion: index + 1,
          modelIdentity: `canonical-${tier}`,
          providerFingerprint: vendorA,
        };
        aliases.set(tierInventoryKey(member.modelId, member.modelVersion), {
          alias: `${tier}-alias`,
          modelIdentity: member.modelIdentity,
          providerFingerprint: member.providerFingerprint,
          capabilities: { streaming: true, structuredOutput: true },
        });
        return {
          tier,
          mappingId: `${tier}-map`,
          mappingVersion: index + 1,
          poolId: `${tier}-pool`,
          poolVersion: index + 4,
          members: [member],
        };
      }),
    };
    const fiveTierInput: PinnedTierCapabilitiesInput = {
      ...original,
      aliases,
      readback: fiveTierReadback,
      requirements: tiers.map((tier) => ({ tier, capabilities: ['streaming'] as const })),
      vendorPairs: [],
    };
    expect(validatePinnedTierCapabilities(fiveTierInput).tiers.map(({ tier }) => tier)).toEqual(
      tiers,
    );

    aliases.set(tierInventoryKey('test-model', 3), {
      ...aliases.get(tierInventoryKey('test-model', 3))!,
      modelIdentity: 'untrusted-drift',
    });
    expect(() => validatePinnedTierCapabilities(fiveTierInput)).toThrow(/identity.*test-model@3/i);
  });

  it('reports missing tiers and missing exact member revisions', () => {
    const missingTier: PinnedTierCapabilitiesInput = {
      ...setup(),
      requirements: [{ tier: 'deep', capabilities: ['streaming'] }],
    };
    expect(() => validatePinnedTierCapabilities(missingTier)).toThrow(
      /Missing requirements for tier.*review/,
    );

    const base = setup();
    const missingAliases = new Map(base.aliases);
    missingAliases.delete(tierInventoryKey('deep-v2', 3));
    const missingAlias: PinnedTierCapabilitiesInput = { ...base, aliases: missingAliases };
    expect(() => validatePinnedTierCapabilities(missingAlias)).toThrow(
      /Missing alias data for deep-v2@3/,
    );
  });

  it('accepts a 200-character model ID with the largest supported version', () => {
    const modelId = 'm'.repeat(200);
    const modelVersion = 2_147_483_647;
    const modelIdentity = 'canonical-long-model';
    const input: PinnedTierCapabilitiesInput = {
      readback: {
        tenant: 'trusted-tenant',
        tiers: [
          {
            tier: 'long-model-tier',
            mappingId: 'long-model-map',
            mappingVersion: 1,
            poolId: 'long-model-pool',
            poolVersion: 1,
            members: [
              {
                modelId,
                modelVersion,
                modelIdentity,
                providerFingerprint: vendorA,
              },
            ],
          },
        ],
      },
      aliases: new Map([
        [
          tierInventoryKey(modelId, modelVersion),
          {
            alias: 'long-model',
            modelIdentity,
            providerFingerprint: vendorA,
            capabilities: { streaming: true, structuredOutput: true },
          },
        ],
      ]),
      requirements: [{ tier: 'long-model-tier', capabilities: ['streaming'] }],
      vendorPairs: [],
    };

    expect(validatePinnedTierCapabilities(input).aliases).toContainEqual(
      expect.objectContaining({ alias: 'long-model', model: `${modelId}@${modelVersion}` }),
    );
  });
});
