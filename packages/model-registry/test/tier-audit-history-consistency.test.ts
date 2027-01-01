import { describe, expect, it, vi } from 'vitest';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierReadbackInput,
  type TierReadbackSnapshot,
  type TierReadbackStoreMapping,
} from '../src/tier-readback.js';
import {
  MAX_TIER_READBACK_AUDIT_HISTORY_SNAPSHOTS,
  projectTierReadbackAuditHistory,
} from '../src/tier-audit-history-consistency.js';

const fingerprint = (letter: string) => `sha256:${letter.repeat(64)}`;
const tierNames = ['router', 'standard', 'deep', 'verifier', 'remediation'];
const genericError = 'Invalid tier readback audit diff';

function snapshotInput(
  revision: number,
  variants: Record<string, string[]> = {},
  tenant = 'tenant-a',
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
      tenant,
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

async function read(
  revision: number,
  variants: Record<string, string[]> = {},
  tenant = 'tenant-a',
) {
  const fixture = snapshotInput(revision, variants, tenant);
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      fixture.rows.find((row) => row.id === ref.id && row.version === ref.version) ?? null,
  );
  return validateTierReadback(fixture.input, { getTierMapping });
}

function expectGenericRejection(fn: () => unknown): TypeError {
  let caught: unknown;
  let returned = false;
  try {
    fn();
    returned = true;
  } catch (error) {
    caught = error;
  }
  expect(returned).toBe(false);
  expect(caught).toBeInstanceOf(TypeError);
  expect((caught as TypeError).message).toBe(genericError);
  return caught as TypeError;
}

describe('projectTierReadbackAuditHistory', () => {
  it('preserves legitimate A to B to A rollback and omits provider fingerprints', async () => {
    const a = await read(1, { deep: ['primary-a', 'fb-a'] });
    const b = await read(2, { deep: ['primary-b', 'fb-b'] });
    const history = projectTierReadbackAuditHistory([a, b, a], { sameMappingScope: true });

    expect(history.tenant).toBe('tenant-a');
    expect(history.diffs).toHaveLength(2);
    expect(Object.isFrozen(history)).toBe(true);
    expect(Object.isFrozen(history.diffs)).toBe(true);

    const firstDeep = history.diffs[0]!.tiers.find((tier) => tier.tier === 'deep')!;
    const secondDeep = history.diffs[1]!.tiers.find((tier) => tier.tier === 'deep')!;
    expect(firstDeep.oldMapping).toEqual({ id: 'deep-mapping', version: 1 });
    expect(firstDeep.newMapping).toEqual({ id: 'deep-mapping', version: 2 });
    expect(firstDeep.primary.changed).toBe(true);
    expect(secondDeep.oldMapping).toEqual({ id: 'deep-mapping', version: 2 });
    expect(secondDeep.newMapping).toEqual({ id: 'deep-mapping', version: 1 });
    expect(secondDeep.primary.old).toEqual(firstDeep.primary.new);
    expect(secondDeep.primary.new).toEqual(firstDeep.primary.old);

    expect(JSON.stringify(history)).not.toContain('providerFingerprint');
    expect(JSON.stringify(history)).not.toContain('sha256:');
  });

  it('rejects A to B to A with conflicting mapping membership and returns no partial history', async () => {
    const a1 = await read(1, { deep: ['primary-a', 'fb-1', 'fb-2'] });
    const b = await read(2, { deep: ['primary-b', 'fb-b'] });
    const aConflict = await read(1, { deep: ['primary-a', 'fb-2', 'fb-1'] });

    const error = expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a1, b, aConflict], { sameMappingScope: true }),
    );
    expect(error.message).not.toContain('deep-mapping');
    expect(error.message).not.toContain('fb-1');
  });

  it('rejects A to B to A with conflicting pool membership under a new mapping version', async () => {
    const a = await read(1, { router: ['p1', 'fb-a'] });
    const b = await read(2, { router: ['p2', 'fb-b'] });
    const aRevisedBase = await read(3, { router: ['p1', 'fb-changed'] });
    const aPoolConflict: TierReadbackSnapshot = {
      ...aRevisedBase,
      tiers: aRevisedBase.tiers.map((tier) =>
        tier.tier === 'router'
          ? {
              ...tier,
              poolId: 'router-pool',
              poolVersion: 1,
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, b, aPoolConflict], { sameMappingScope: true }),
    );
  });

  it('allows shared pool revisions with identical ordered members across nonadjacent snapshots', async () => {
    const a = await read(1, { deep: ['p', 'fb-1', 'fb-2'] });
    const b = await read(2, { deep: ['other', 'fb-other'] });
    const cBase = await read(3, { deep: ['c-primary', 'c-fb'] });
    const sharedPool = a.tiers.find((tier) => tier.tier === 'deep')!;
    const c: TierReadbackSnapshot = {
      ...cBase,
      tiers: cBase.tiers.map((tier) =>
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

    const history = projectTierReadbackAuditHistory([a, b, c], { sameMappingScope: true });
    expect(history.diffs).toHaveLength(2);
    expect(history.diffs[1]!.tiers.find((tier) => tier.tier === 'remediation')?.newPool).toEqual({
      id: 'deep-pool',
      version: 1,
    });
    expect(JSON.stringify(history)).not.toContain('providerFingerprint');
  });

  it('rejects cross-tier mapping revision reuse across nonadjacent snapshots', async () => {
    const a = await read(1);
    const b = await read(2);
    const cBase = await read(3);
    const routerA = a.tiers.find((tier) => tier.tier === 'router')!;
    const c: TierReadbackSnapshot = {
      ...cBase,
      tiers: cBase.tiers.map((tier) =>
        tier.tier === 'standard'
          ? {
              ...tier,
              mappingId: routerA.mappingId,
              mappingVersion: routerA.mappingVersion,
              poolId: routerA.poolId,
              poolVersion: routerA.poolVersion,
              members: routerA.members,
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, b, c], { sameMappingScope: true }),
    );
  });

  it('rejects cross-tier pool revision reuse with different ordered members across nonadjacent snapshots', async () => {
    const a = await read(1, { router: ['p1', 'fb-a', 'fb-b'] });
    const b = await read(2);
    const cBase = await read(3);
    const routerA = a.tiers.find((tier) => tier.tier === 'router')!;
    const c: TierReadbackSnapshot = {
      ...cBase,
      tiers: cBase.tiers.map((tier) =>
        tier.tier === 'verifier'
          ? {
              ...tier,
              poolId: routerA.poolId,
              poolVersion: routerA.poolVersion,
              members: [routerA.members[0]!, routerA.members[2]!, routerA.members[1]!],
            }
          : tier,
      ),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, b, c], { sameMappingScope: true }),
    );
  });

  it('rejects switched tenants anywhere in the sequence and requires scope confirmation', async () => {
    const a = await read(1, {}, 'tenant-a');
    const bOther = await read(2, {}, 'tenant-b');
    const c = await read(3, {}, 'tenant-a');

    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, bOther, c], { sameMappingScope: true }),
    );
    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, c], { sameMappingScope: false }),
    );
  });

  it('produces identical ordered diffs when tier arrays are validly reordered', async () => {
    const a = await read(1);
    const b = await read(2);
    const c = await read(3);
    const canonical = projectTierReadbackAuditHistory([a, b, c], { sameMappingScope: true });
    const reordered = projectTierReadbackAuditHistory(
      [
        { ...a, tiers: [...a.tiers].reverse() },
        { ...b, tiers: [b.tiers[2]!, b.tiers[0]!, b.tiers[4]!, b.tiers[1]!, b.tiers[3]!] },
        { ...c, tiers: [c.tiers[4]!, c.tiers[3]!, c.tiers[1]!, c.tiers[0]!, c.tiers[2]!] },
      ],
      { sameMappingScope: true },
    );

    expect(reordered).toEqual(canonical);
    expect(
      reordered.diffs.every(
        (diff) => diff.tiers.map((t) => t.tier).join(',') === [...tierNames].sort().join(','),
      ),
    ).toBe(true);
  });

  it('rejects malformed middle entries and mismatched tier sets without partial output', async () => {
    const a = await read(1);
    const b = await read(2);
    const c = await read(3);
    const malformedMiddle: TierReadbackSnapshot = {
      ...b,
      tiers: b.tiers.map((tier) =>
        tier.tier === 'deep'
          ? {
              ...tier,
              members: [
                {
                  ...tier.members[0]!,
                  providerFingerprint: 'not-a-sha256',
                },
              ],
            }
          : tier,
      ),
    };
    const missingTierMiddle: TierReadbackSnapshot = {
      ...b,
      tiers: b.tiers.filter((tier) => tier.tier !== 'verifier'),
    };

    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, malformedMiddle, c], { sameMappingScope: true }),
    );
    expectGenericRejection(() =>
      projectTierReadbackAuditHistory([a, missingTierMiddle, c], { sameMappingScope: true }),
    );
  });

  it('enforces sequence length bounds', async () => {
    const a = await read(1);
    const tooMany = await Promise.all(
      Array.from({ length: MAX_TIER_READBACK_AUDIT_HISTORY_SNAPSHOTS + 1 }, (_, index) =>
        read(index + 1),
      ),
    );

    expectGenericRejection(() => projectTierReadbackAuditHistory([], { sameMappingScope: true }));
    expectGenericRejection(() => projectTierReadbackAuditHistory([a], { sameMappingScope: true }));
    expectGenericRejection(() =>
      projectTierReadbackAuditHistory(tooMany, { sameMappingScope: true }),
    );
  });
});
