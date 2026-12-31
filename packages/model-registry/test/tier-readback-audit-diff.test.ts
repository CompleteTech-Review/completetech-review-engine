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

describe('projectTierReadbackAuditDiff', () => {
  it('projects all five tiers by identity, despite reversed input order, and reports revision only', async () => {
    const before = await read(1);
    const after = await read(2);
    const projection = projectTierReadbackAuditDiff(
      before,
      { ...after, tiers: [...after.tiers].reverse() },
      {
        sameMappingScope: true,
      },
    );

    expect(projection.tiers.map((tier) => tier.tier)).toEqual([...tierNames].sort());
    expect(projection.tiers.every((tier) => tier.revisionOnly)).toBe(true);
    expect(projection.tiers.every((tier) => tier.membership === 'unchanged')).toBe(true);
    expect(projection.tiers.find((tier) => tier.tier === 'router')?.primary.old?.modelId).toBe(
      'shared-model',
    );
    expect(before.tiers.find((tier) => tier.tier === 'standard')?.members).toContainEqual({
      modelId: 'shared-model',
      modelVersion: 2,
      modelIdentity: 'identity:shared-model@2',
      providerFingerprint: expect.any(String),
    });
    expect(JSON.stringify(projection)).not.toContain('providerFingerprint');
  });

  it('reports primary changes, fallback additions, removals and ordering separately', async () => {
    const before = await read(1, { deep: ['shared', 'old-fallback', 'stable', 'retired'] });
    const after = await read(2, {
      deep: ['new-primary', 'stable', 'old-fallback', 'new-fallback'],
    });
    const diff = projectTierReadbackAuditDiff(before, after, { sameMappingScope: true });
    const deep = diff.tiers.find((tier) => tier.tier === 'deep')!;

    expect(deep.membership).toBe('changed');
    expect(deep.primary).toEqual({
      changed: true,
      old: { modelId: 'shared', modelVersion: 1, modelIdentity: 'identity:shared@1' },
      new: { modelId: 'new-primary', modelVersion: 1, modelIdentity: 'identity:new-primary@1' },
    });
    expect(deep.fallbacks.added).toEqual([
      { modelId: 'new-fallback', modelVersion: 1, modelIdentity: 'identity:new-fallback@1' },
    ]);
    expect(deep.fallbacks.removed).toEqual([
      { modelId: 'retired', modelVersion: 1, modelIdentity: 'identity:retired@1' },
    ]);
    expect(deep.fallbacks.orderChanged).toBe(true);
    expect(deep.revisionOnly).toBe(false);
  });

  it('does not report revision only when a fallback is appended', async () => {
    const before = await read(1, { router: ['A', 'B'] });
    const after = await read(2, { router: ['A', 'B', 'C'] });
    const router = projectTierReadbackAuditDiff(before, after, {
      sameMappingScope: true,
    }).tiers.find((tier) => tier.tier === 'router')!;

    expect(router.membership).toBe('changed');
    expect(router.fallbacks.added).toEqual([
      { modelId: 'C', modelVersion: 1, modelIdentity: 'identity:C@1' },
    ]);
    expect(router.revisionOnly).toBe(false);
  });

  it('reports a promoted fallback and demoted primary as fallback addition and removal', async () => {
    const before = await read(1, { router: ['X', 'Y'] });
    const after = await read(2, { router: ['Y', 'X'] });
    const router = projectTierReadbackAuditDiff(before, after, {
      sameMappingScope: true,
    }).tiers.find((tier) => tier.tier === 'router')!;

    expect(router.fallbacks.added).toEqual([
      { modelId: 'X', modelVersion: 1, modelIdentity: 'identity:X@1' },
    ]);
    expect(router.fallbacks.removed).toEqual([
      { modelId: 'Y', modelVersion: 1, modelIdentity: 'identity:Y@1' },
    ]);
    expect(router.fallbacks.orderChanged).toBe(false);
  });

  it('compares fallback ordering only among models that remain fallbacks', async () => {
    const before = await read(1, { router: ['A', 'B', 'C'] });
    const after = await read(2, { router: ['B', 'A', 'C'] });
    const router = projectTierReadbackAuditDiff(before, after, {
      sameMappingScope: true,
    }).tiers.find((tier) => tier.tier === 'router')!;

    expect(router.fallbacks.added).toEqual([
      { modelId: 'A', modelVersion: 1, modelIdentity: 'identity:A@1' },
    ]);
    expect(router.fallbacks.removed).toEqual([
      { modelId: 'B', modelVersion: 1, modelIdentity: 'identity:B@1' },
    ]);
    expect(router.fallbacks.orderChanged).toBe(false);
  });

  it('rejects mismatched tenants and requires explicit scope confirmation', async () => {
    const before = await read(1);
    const otherTenant = { ...before, tenant: 'tenant-b' };
    expect(() =>
      projectTierReadbackAuditDiff(before, otherTenant, { sameMappingScope: true }),
    ).toThrow();
    expect(() =>
      projectTierReadbackAuditDiff(before, before, { sameMappingScope: false }),
    ).toThrow();
  });

  it('rejects conflicting contents behind identical mapping and pool pins', async () => {
    const before = await read(1);
    const changedMember = await read(1, { router: ['different-primary', 'router-fallback'] });
    expect(() =>
      projectTierReadbackAuditDiff(before, changedMember, { sameMappingScope: true }),
    ).toThrow();

    const revised = await read(2, { router: ['different-primary', 'router-fallback'] });
    const changedPoolContent: TierReadbackSnapshot = {
      ...revised,
      tiers: revised.tiers.map((tier) =>
        tier.tier === 'router'
          ? {
              ...tier,
              poolVersion: before.tiers.find((entry) => entry.tier === 'router')!.poolVersion,
            }
          : tier,
      ),
    };
    expect(() =>
      projectTierReadbackAuditDiff(before, changedPoolContent, { sameMappingScope: true }),
    ).toThrow();
  });
});
