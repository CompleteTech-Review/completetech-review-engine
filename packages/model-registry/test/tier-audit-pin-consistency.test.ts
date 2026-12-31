import { describe, expect, it, vi } from 'vitest';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierReadbackInput,
  type TierReadbackSnapshot,
  type TierReadbackStoreMapping,
} from '../src/tier-readback.js';
import { projectTierReadbackAuditDiff } from '../src/tier-readback-audit-diff.js';

const fingerprint = (letter: string) => `sha256:${letter.repeat(64)}`;
const tierNames = ['router', 'standard', 'deep', 'verifier', 'remediation'];
const genericError = 'Invalid tier readback audit diff';

function snapshotInput(
  revision: number,
  variants: Record<string, string[]> = {},
): {
  input: TierReadbackInput;
  rows: TierReadbackStoreMapping[];
} {
  const rows = tierNames.map((tier) => {
    const defaultAliases =
      tier === 'router'
        ? ['shared-model', 'router-fallback']
        : tier === 'standard'
          ? ['standard-primary', 'shared-model']
          : [`${tier}-primary`, `${tier}-fallback`];
    const aliases = variants[tier] ?? defaultAliases;
    return {
      id: `${tier}-mapping`,
      version: revision,
      tierKey: tier,
      poolId: `${tier}-pool`,
      poolVersion: revision,
      members: aliases.map((modelId) => ({
        modelId,
        modelVersion: modelId === 'shared-model' && tier === 'standard' ? 2 : 1,
      })),
    };
  });
  const inventory = new Map();
  for (const row of rows) {
    for (const member of row.members) {
      inventory.set(tierInventoryKey(member.modelId, member.modelVersion), {
        modelIdentity: `identity:${member.modelId}@${member.modelVersion}`,
        providerFingerprint: fingerprint(String.fromCharCode(97 + tierNames.indexOf(row.tierKey))),
      });
    }
  }
  return {
    input: {
      tenant: 'tenant-a',
      mappings: rows.map((row) => ({
        id: row.id,
        version: row.version,
        tier: row.tierKey,
        poolId: row.poolId,
        poolVersion: row.poolVersion,
      })),
      inventory,
      vendorPairs: [],
    },
    rows,
  };
}

async function read(revision: number, variants: Record<string, string[]> = {}) {
  const fixture = snapshotInput(revision, variants);
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      fixture.rows.find((row) => row.id === ref.id && row.version === ref.version) ?? null,
  );
  return validateTierReadback(fixture.input, { getTierMapping });
}

function expectGenericRejection(fn: () => unknown) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TypeError);
  expect((caught as TypeError).message).toBe(genericError);
}

describe('tier audit pin consistency', () => {
  it('rejects a mapping revision reused under a different tier across snapshots', async () => {
    const before = await read(1);
    const afterBase = await read(2);
    const routerBefore = before.tiers.find((tier) => tier.tier === 'router')!;
    const after: TierReadbackSnapshot = {
      ...afterBase,
      tiers: afterBase.tiers.map((tier) =>
        tier.tier === 'standard'
          ? {
              ...tier,
              mappingId: routerBefore.mappingId,
              mappingVersion: routerBefore.mappingVersion,
              poolId: routerBefore.poolId,
              poolVersion: routerBefore.poolVersion,
              members: routerBefore.members,
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditDiff(before, after, { sameMappingScope: true }),
    );
  });

  it('rejects a mapping revision reused under a different tier within a single snapshot', async () => {
    const base = await read(1);
    const router = base.tiers.find((tier) => tier.tier === 'router')!;
    const after: TierReadbackSnapshot = {
      ...base,
      tiers: base.tiers.map((tier) =>
        tier.tier === 'standard'
          ? {
              ...tier,
              mappingId: router.mappingId,
              mappingVersion: router.mappingVersion,
              poolId: router.poolId,
              poolVersion: router.poolVersion,
              members: router.members,
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditDiff(base, after, { sameMappingScope: true }),
    );
  });

  it('rejects swapped mapping IDs between tiers even when pools remain unchanged', async () => {
    const before = await read(1);
    const router = before.tiers.find((tier) => tier.tier === 'router')!;
    const standard = before.tiers.find((tier) => tier.tier === 'standard')!;
    const swapped: TierReadbackSnapshot = {
      ...before,
      tiers: before.tiers.map((tier) => {
        if (tier.tier === 'router') {
          return {
            ...tier,
            mappingId: standard.mappingId,
            mappingVersion: standard.mappingVersion,
          };
        }
        if (tier.tier === 'standard') {
          return { ...tier, mappingId: router.mappingId, mappingVersion: router.mappingVersion };
        }
        return tier;
      }),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditDiff(before, swapped, { sameMappingScope: true }),
    );
  });

  it('rejects a shared pool revision with different ordered member data across tiers', async () => {
    const before = await read(1);
    const router = before.tiers.find((tier) => tier.tier === 'router')!;
    const afterBase = await read(2);
    const after: TierReadbackSnapshot = {
      ...afterBase,
      tiers: afterBase.tiers.map((tier) =>
        tier.tier === 'standard'
          ? {
              ...tier,
              poolId: router.poolId,
              poolVersion: router.poolVersion,
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditDiff(before, after, { sameMappingScope: true }),
    );
  });

  it('rejects a shared pool revision with changed fallback order within or across tiers', async () => {
    const before = await read(1, { deep: ['primary', 'fb-a', 'fb-b'] });
    const reorderedSameTier = await read(1, { deep: ['primary', 'fb-b', 'fb-a'] });

    expectGenericRejection(() =>
      projectTierReadbackAuditDiff(before, reorderedSameTier, { sameMappingScope: true }),
    );

    const deepBefore = before.tiers.find((tier) => tier.tier === 'deep')!;
    const afterBase = await read(2, { deep: ['primary', 'fb-a', 'fb-b'] });
    const reorderedCrossTier: TierReadbackSnapshot = {
      ...afterBase,
      tiers: afterBase.tiers.map((tier) =>
        tier.tier === 'verifier'
          ? {
              ...tier,
              poolId: deepBefore.poolId,
              poolVersion: deepBefore.poolVersion,
              members: [deepBefore.members[0]!, deepBefore.members[2]!, deepBefore.members[1]!],
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditDiff(before, reorderedCrossTier, { sameMappingScope: true }),
    );
  });

  it('allows repeated pool revisions with identical ordered members across tiers and distinct versions', async () => {
    const base = await read(1, { deep: ['p', 'fb-1', 'fb-2'] });
    const sharedPool = base.tiers.find((tier) => tier.tier === 'deep')!;
    const before: TierReadbackSnapshot = {
      ...base,
      tiers: base.tiers.map((tier) =>
        tier.tier === 'remediation'
          ? {
              ...tier,
              poolId: sharedPool.poolId,
              poolVersion: sharedPool.poolVersion,
              members: sharedPool.members,
            }
          : tier,
      ),
    };
    const afterBase = await read(2, { deep: ['p', 'fb-2', 'fb-1'] });
    const after: TierReadbackSnapshot = {
      ...afterBase,
      tiers: afterBase.tiers.map((tier) =>
        tier.tier === 'remediation'
          ? {
              ...tier,
              poolId: afterBase.tiers.find((entry) => entry.tier === 'deep')!.poolId,
              poolVersion: afterBase.tiers.find((entry) => entry.tier === 'deep')!.poolVersion,
              members: afterBase.tiers.find((entry) => entry.tier === 'deep')!.members,
            }
          : tier,
      ),
    };

    const diff = projectTierReadbackAuditDiff(before, after, { sameMappingScope: true });
    expect(diff.tiers.find((tier) => tier.tier === 'deep')?.fallbacks.orderChanged).toBe(true);
    expect(diff.tiers.find((tier) => tier.tier === 'remediation')?.fallbacks.orderChanged).toBe(
      true,
    );
    expect(diff.tiers.find((tier) => tier.tier === 'remediation')?.oldPool).toEqual({
      id: 'deep-pool',
      version: 1,
    });
    expect(diff.tiers.find((tier) => tier.tier === 'remediation')?.newPool).toEqual({
      id: 'deep-pool',
      version: 2,
    });
  });

  it('produces identical results when tier arrays are validly reordered', async () => {
    const before = await read(1);
    const after = await read(2);
    const canonical = projectTierReadbackAuditDiff(before, after, { sameMappingScope: true });
    const reordered = projectTierReadbackAuditDiff(
      { ...before, tiers: [...before.tiers].reverse() },
      {
        ...after,
        tiers: [
          after.tiers[2]!,
          after.tiers[0]!,
          after.tiers[4]!,
          after.tiers[1]!,
          after.tiers[3]!,
        ],
      },
      { sameMappingScope: true },
    );

    expect(reordered).toEqual(canonical);
    expect(reordered.tiers.map((tier) => tier.tier)).toEqual([...tierNames].sort());
  });
});
