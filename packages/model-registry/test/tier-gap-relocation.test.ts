import { describe, expect, it } from 'vitest';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';
import {
  comparePinnedTierCapabilityGaps,
  type TierGapRelocationInput,
} from '../src/tier-gap-relocation.js';
import type { PinnedTierCapabilitiesInput } from '../src/pinned-tier-capabilities.js';

const fingerprint = `sha256:${'a'.repeat(64)}`;

function setup(): PinnedTierCapabilitiesInput {
  const members = [
    {
      modelId: 'alpha',
      modelVersion: 1,
      modelIdentity: 'alpha-id',
      providerFingerprint: fingerprint,
    },
    {
      modelId: 'beta',
      modelVersion: 1,
      modelIdentity: 'beta-id',
      providerFingerprint: fingerprint,
    },
    {
      modelId: 'shared',
      modelVersion: 3,
      modelIdentity: 'shared-id',
      providerFingerprint: fingerprint,
    },
  ];
  const readback: TierReadbackSnapshot = {
    tenant: 'tenant-a',
    tiers: [
      {
        tier: 'deep',
        mappingId: 'deep-map',
        mappingVersion: 1,
        poolId: 'deep-pool',
        poolVersion: 1,
        members: members.slice(0, 2),
      },
    ],
  };
  const aliases = new Map(
    members.map((member) => [
      tierInventoryKey(member.modelId, member.modelVersion),
      {
        alias: `${member.modelId}-alias`,
        modelIdentity: member.modelIdentity,
        providerFingerprint: member.providerFingerprint,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ]),
  );
  return {
    readback,
    aliases,
    requirements: [{ tier: 'deep', capabilities: ['streaming'] }],
    vendorPairs: [],
  };
}

const compare = (before: PinnedTierCapabilitiesInput, after: PinnedTierCapabilitiesInput) =>
  comparePinnedTierCapabilityGaps(before, after, { sameMappingScope: true });

describe('comparePinnedTierCapabilityGaps', () => {
  it('tracks simultaneous reordering and capability loss as a persistent moved gap', () => {
    let before = setup();
    const beforeAliases = new Map(before.aliases);
    beforeAliases.set(tierInventoryKey('alpha', 1), {
      ...beforeAliases.get(tierInventoryKey('alpha', 1))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    before = { ...before, aliases: beforeAliases };
    let after = setup();
    after = {
      ...after,
      readback: {
        ...after.readback,
        tiers: [
          { ...after.readback.tiers[0]!, members: [...after.readback.tiers[0]!.members].reverse() },
        ],
      },
    };
    const aliases = new Map(after.aliases);
    aliases.set(tierInventoryKey('alpha', 1), {
      ...aliases.get(tierInventoryKey('alpha', 1))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    after = { ...after, aliases };
    const result = compare(before, after);
    expect(result.persistent).toEqual([
      expect.objectContaining({
        tier: 'deep',
        modelId: 'alpha',
        moved: true,
        beforePosition: 'primary',
        afterPosition: 'fallback',
      }),
    ]);
  });

  it('keeps the same exact model in separate tiers as separate gaps', () => {
    let before = setup();
    before = {
      ...before,
      readback: {
        ...before.readback,
        tiers: [
          ...before.readback.tiers,
          {
            ...before.readback.tiers[0]!,
            tier: 'review',
            mappingId: 'review-map',
            poolId: 'review-pool',
            members: [before.readback.tiers[0]!.members[0]!],
          },
        ],
      },
      requirements: [
        ...before.requirements,
        { tier: 'review', capabilities: ['structuredOutput'] },
      ],
    };
    const aliases = new Map(before.aliases);
    aliases.set(tierInventoryKey('alpha', 1), {
      ...aliases.get(tierInventoryKey('alpha', 1))!,
      capabilities: { streaming: false, structuredOutput: false },
    });
    before = { ...before, aliases };
    const result = compare(before, before);
    expect(result.persistent.map((gap) => [gap.tier, gap.capability])).toEqual([
      ['deep', 'streaming'],
      ['review', 'structuredOutput'],
    ]);
  });

  it('treats a revision replacement as a removed gap and an introduced gap', () => {
    let before = setup();
    const aliases = new Map(before.aliases);
    aliases.set(tierInventoryKey('alpha', 1), {
      ...aliases.get(tierInventoryKey('alpha', 1))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    before = { ...before, aliases };
    let after = setup();
    const newer = { ...after.readback.tiers[0]!.members[0]!, modelVersion: 2 };
    after = {
      ...after,
      readback: {
        ...after.readback,
        tiers: [
          { ...after.readback.tiers[0]!, members: [newer, after.readback.tiers[0]!.members[1]!] },
        ],
      },
      aliases: new Map(after.aliases).set(tierInventoryKey('alpha', 2), {
        ...aliases.get(tierInventoryKey('alpha', 1))!,
        alias: 'alpha-v2',
        capabilities: { streaming: false, structuredOutput: true },
      }),
    };
    const result = compare(before, after);
    expect(result.noLongerReported).toEqual([
      expect.objectContaining({ modelId: 'alpha', modelVersion: 1, reason: 'member-removed' }),
    ]);
    expect(result.introduced).toEqual([
      expect.objectContaining({ modelId: 'alpha', modelVersion: 2, code: 'missing-capability' }),
    ]);
  });

  it('reports alias recovery revealing a missing capability', () => {
    let before = setup();
    let after = setup();
    const beforeAliases = new Map(before.aliases);
    beforeAliases.delete(tierInventoryKey('alpha', 1));
    before = { ...before, aliases: beforeAliases };
    const afterAliases = new Map(after.aliases);
    afterAliases.set(tierInventoryKey('alpha', 1), {
      ...afterAliases.get(tierInventoryKey('alpha', 1))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    after = { ...after, aliases: afterAliases };
    const result = compare(before, after);
    expect(result.noLongerReported).toEqual([
      expect.objectContaining({ code: 'missing-alias', modelId: 'alpha' }),
    ]);
    expect(result.introduced).toEqual([
      expect.objectContaining({
        code: 'missing-capability',
        modelId: 'alpha',
        capability: 'streaming',
      }),
    ]);
  });

  it('preserves unrelated validation failures as inconclusive when no diagnostic is attributable', () => {
    let before = setup();
    const after = setup();
    before = { ...before, vendorPairs: [{ first: 'missing', second: 'other' }] };
    const result = compare(before, after);
    expect(result.before).toMatchObject({
      valid: false,
      validationError: 'validation-failed',
      diagnostics: [],
    });
    expect(result.inconclusive).toEqual({ before: true, after: false });
  });

  it('rejects comparisons without same-scope attestation', () => {
    const input: TierGapRelocationInput = { sameMappingScope: false };
    expect(() => comparePinnedTierCapabilityGaps(setup(), setup(), input)).toThrow();
  });

  it('rejects snapshots from different tenants even if scope attestation is supplied', () => {
    const before = setup();
    const after = {
      ...setup(),
      readback: { ...setup().readback, tenant: 'tenant-b' },
    };
    expect(() =>
      comparePinnedTierCapabilityGaps(before, after, { sameMappingScope: true }),
    ).toThrow();
  });
});
