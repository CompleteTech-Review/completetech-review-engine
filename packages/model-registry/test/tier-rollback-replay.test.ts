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
  type TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;
const vendorD = `sha256:${'d'.repeat(64)}`;
const vendorE = `sha256:${'e'.repeat(64)}`;

type Revision = {
  modelId: string;
  modelVersion: number;
  modelIdentity: string;
  providerFingerprint: string;
};

function makeRevision(
  modelId: string,
  modelVersion: number,
  modelIdentity: string,
  providerFingerprint: string,
): Revision {
  return { modelId, modelVersion, modelIdentity, providerFingerprint };
}

function mapping(
  version: number,
  poolVersion: number,
  deep: readonly Revision[],
): TierReadbackStoreMapping[] {
  const review = deep.find(({ modelId }) => modelId === 'review-model');
  if (!review) throw new Error('Synthetic review revision is missing');
  return [
    {
      id: 'deep-map',
      version,
      tierKey: 'deep',
      poolId: 'deep-pool',
      poolVersion,
      members: deep
        .filter(({ modelId }) => modelId !== 'review-model')
        .map(({ modelId, modelVersion }) => ({ modelId, modelVersion })),
    },
    {
      id: 'review-map',
      version,
      tierKey: 'review',
      poolId: 'review-pool',
      poolVersion,
      members: [{ modelId: review.modelId, modelVersion: review.modelVersion }],
    },
  ];
}

function references(version: number, poolVersion: number): TierMappingReference[] {
  return [
    { id: 'deep-map', version, tier: 'deep', poolId: 'deep-pool', poolVersion },
    { id: 'review-map', version, tier: 'review', poolId: 'review-pool', poolVersion },
  ];
}

function inventory(revisions: readonly Revision[]): Map<string, TrustedTierModel> {
  return new Map(
    revisions.map((revision) => [
      tierInventoryKey(revision.modelId, revision.modelVersion),
      {
        modelIdentity: revision.modelIdentity,
        providerFingerprint: revision.providerFingerprint,
      },
    ]),
  );
}

function aliases(revisions: readonly Revision[], structuredOutput = true) {
  return new Map<string, TrustedPinnedTierAlias>(
    revisions.map((revision) => [
      tierInventoryKey(revision.modelId, revision.modelVersion),
      {
        alias: `${revision.modelId}-v${revision.modelVersion}`,
        modelIdentity: revision.modelIdentity,
        providerFingerprint: revision.providerFingerprint,
        capabilities: { streaming: true, structuredOutput },
      },
    ]),
  );
}

const a = [
  makeRevision('deep-primary', 1, 'deep-primary-v1', vendorA),
  makeRevision('deep-secondary', 1, 'deep-secondary-v1', vendorC),
  makeRevision('review-model', 1, 'review-v1', vendorB),
];
const b = [
  makeRevision('deep-primary', 2, 'deep-primary-v2', vendorD),
  makeRevision('deep-secondary', 2, 'deep-secondary-v2', vendorE),
  makeRevision('review-model', 2, 'review-v2', vendorB),
];

describe('tier mapping rollback replay', () => {
  it('revalidates exact model revisions through A to B to A and preserves each snapshot', async () => {
    const records = [...mapping(1, 1, a), ...mapping(2, 2, b), ...mapping(3, 1, a)];
    const reads: Array<{ tenant: string; id: string; version: number }> = [];
    const getTierMapping = vi.fn(async (tenant: string, ref: { id: string; version: number }) => {
      reads.push({ tenant, ...ref });
      return (
        records.find((record) => record.id === ref.id && record.version === ref.version) ?? null
      );
    });
    const store = { getTierMapping };
    const makeReadbackInput = (
      version: number,
      poolVersion: number,
      models: readonly Revision[],
    ): TierReadbackInput => ({
      tenant: 'synthetic-tenant',
      mappings: references(version, poolVersion),
      inventory: inventory(models),
      vendorPairs: [{ first: 'deep', second: 'review' }],
    });
    const pinned = (
      snapshot: Awaited<ReturnType<typeof validateTierReadback>>,
      models: readonly Revision[],
      loseSecondaryStructuredOutput = false,
    ) => {
      const aliasSnapshot = aliases(models);
      if (loseSecondaryStructuredOutput && models === b) {
        const key = tierInventoryKey('deep-secondary', 2);
        const secondary = aliasSnapshot.get(key)!;
        aliasSnapshot.set(key, {
          ...secondary,
          capabilities: { ...secondary.capabilities, structuredOutput: false },
        });
      }
      return validatePinnedTierCapabilities({
        readback: snapshot,
        aliases: aliasSnapshot,
        requirements: [
          { tier: 'deep', capabilities: ['streaming', 'structuredOutput'] },
          { tier: 'review', capabilities: ['streaming'] },
        ],
        vendorPairs: [{ first: 'deep', second: 'review' }],
      });
    };

    const first = await validateTierReadback(makeReadbackInput(1, 1, a), store);
    const firstCapabilities = pinned(first, a);
    const firstSerialized = JSON.stringify(first);
    const firstCapabilitiesSerialized = JSON.stringify(firstCapabilities);

    const secondInput = makeReadbackInput(2, 2, b);
    const second = await validateTierReadback(secondInput, store);
    expect(() => pinned(second, b, true)).toThrow(/deep-secondary@2.*structuredOutput/);
    expect(firstCapabilities.tiers).toHaveLength(2);

    const converged = b.map((revision) => ({ ...revision }));
    converged[1] = { ...converged[1]!, modelIdentity: 'review-v2', providerFingerprint: vendorB };
    await expect(validateTierReadback(makeReadbackInput(2, 2, converged), store)).rejects.toThrow(
      'Invalid independent tier pools',
    );

    const missingOldRevision = inventory([...a.slice(0, 1), ...b]);
    const missingRollbackInput: TierReadbackInput = {
      ...makeReadbackInput(3, 1, a),
      inventory: missingOldRevision,
    };
    await expect(validateTierReadback(missingRollbackInput, store)).rejects.toThrow(
      'Invalid tier mapping readback',
    );
    expect(aliases([...a, ...b]).has(tierInventoryKey('deep-secondary', 1))).toBe(true);
    expect(missingOldRevision.has(tierInventoryKey('deep-secondary', 1))).toBe(false);

    const rollback = await validateTierReadback(makeReadbackInput(3, 1, a), store);
    const rollbackCapabilities = pinned(rollback, a);
    const comparable = (snapshot: typeof first) =>
      snapshot.tiers.map(({ tier, poolId, poolVersion, members }) => ({
        tier,
        poolId,
        poolVersion,
        members,
      }));
    expect(comparable(rollback)).toEqual(comparable(first));
    expect(rollbackCapabilities).toEqual(firstCapabilities);
    expect(JSON.stringify(first)).toBe(firstSerialized);
    expect(JSON.stringify(firstCapabilities)).toBe(firstCapabilitiesSerialized);
    expect(reads).toEqual([
      { tenant: 'synthetic-tenant', id: 'deep-map', version: 1 },
      { tenant: 'synthetic-tenant', id: 'review-map', version: 1 },
      { tenant: 'synthetic-tenant', id: 'deep-map', version: 2 },
      { tenant: 'synthetic-tenant', id: 'review-map', version: 2 },
      { tenant: 'synthetic-tenant', id: 'deep-map', version: 2 },
      { tenant: 'synthetic-tenant', id: 'review-map', version: 2 },
      { tenant: 'synthetic-tenant', id: 'deep-map', version: 3 },
      { tenant: 'synthetic-tenant', id: 'deep-map', version: 3 },
      { tenant: 'synthetic-tenant', id: 'review-map', version: 3 },
    ]);
  });
});
