import { describe, expect, it, vi } from 'vitest';
import { validateIndependentPools } from '../src/independence.js';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierMappingReadStore,
  type TierMappingReference,
  type TierReadbackStoreMapping,
  type TierReadbackStoreMember,
  type TrustedTierModel,
} from '../src/tier-readback.js';
import { projectTierReadbackAuditDiff } from '../src/tier-readback-audit-diff.js';

const TENANT = 'synthetic-tenant';
const VENDOR_A = `sha256:${'a'.repeat(64)}`;
const VENDOR_B = `sha256:${'b'.repeat(64)}`;
const VENDOR_C = `sha256:${'c'.repeat(64)}`;
const VENDOR_ROUTER = `sha256:${'1'.repeat(64)}`;
const VENDOR_STANDARD = `sha256:${'2'.repeat(64)}`;
const VENDOR_REMEDIATION = `sha256:${'3'.repeat(64)}`;
const VENDOR_PAIRS = [{ first: 'deep', second: 'verifier' }] as const;
const TIERS = ['router', 'standard', 'deep', 'verifier', 'remediation'] as const;

type Tier = (typeof TIERS)[number];

interface StoredRevision {
  readonly mapping: TierMappingReference;
  readonly stored: TierReadbackStoreMapping;
}

const member = (modelId: string, modelVersion = 1): TierReadbackStoreMember => ({
  modelId,
  modelVersion,
});

function buildRevision(
  tier: Tier,
  version: number,
  poolVersion: number,
  members: readonly TierReadbackStoreMember[],
): StoredRevision {
  const id = `${tier}-mapping`;
  const poolId = `${tier}-pool`;
  return {
    mapping: { id, version, tier, poolId, poolVersion },
    stored: { id, version, tierKey: tier, poolId, poolVersion, members },
  };
}

function createFixture() {
  const v1: readonly StoredRevision[] = [
    buildRevision('router', 1, 10, [member('router-primary')]),
    buildRevision('standard', 1, 10, [member('standard-primary')]),
    buildRevision('deep', 1, 10, [
      member('deep-alpha'),
      member('deep-gamma'),
      member('deep-delta'),
      member('deep-epsilon'),
    ]),
    buildRevision('verifier', 1, 10, [member('verifier-beta'), member('verifier-beta-fb')]),
    buildRevision('remediation', 1, 10, [member('remediation-primary')]),
  ];

  // Promote deep-gamma to primary, displace deep-alpha out of deep, and swap fallback order.
  const v2: readonly StoredRevision[] = [
    buildRevision('router', 2, 20, [member('router-primary')]),
    buildRevision('standard', 2, 20, [member('standard-primary')]),
    buildRevision('deep', 2, 20, [
      member('deep-gamma'),
      member('deep-epsilon'),
      member('deep-delta'),
    ]),
    buildRevision('verifier', 2, 20, [member('verifier-beta'), member('verifier-beta-fb')]),
    buildRevision('remediation', 2, 20, [member('remediation-primary')]),
  ];

  // Move displaced deep-alpha into verifier as primary; demote verifier-beta to fallback.
  const v3: readonly StoredRevision[] = [
    buildRevision('router', 3, 30, [member('router-primary')]),
    buildRevision('standard', 3, 30, [member('standard-primary')]),
    buildRevision('deep', 3, 30, [
      member('deep-gamma'),
      member('deep-epsilon'),
      member('deep-delta'),
    ]),
    buildRevision('verifier', 3, 30, [
      member('deep-alpha'),
      member('verifier-beta'),
      member('verifier-beta-fb'),
    ]),
    buildRevision('remediation', 3, 30, [member('remediation-primary')]),
  ];

  const inventory = new Map<string, TrustedTierModel>([
    [
      tierInventoryKey('router-primary', 1),
      { modelIdentity: 'identity:router', providerFingerprint: VENDOR_ROUTER },
    ],
    [
      tierInventoryKey('standard-primary', 1),
      { modelIdentity: 'identity:standard', providerFingerprint: VENDOR_STANDARD },
    ],
    [
      tierInventoryKey('remediation-primary', 1),
      { modelIdentity: 'identity:remediation', providerFingerprint: VENDOR_REMEDIATION },
    ],
    [
      tierInventoryKey('deep-alpha', 1),
      { modelIdentity: 'identity:alpha', providerFingerprint: VENDOR_A },
    ],
    [
      tierInventoryKey('deep-gamma', 1),
      { modelIdentity: 'identity:gamma', providerFingerprint: VENDOR_C },
    ],
    [
      tierInventoryKey('deep-delta', 1),
      { modelIdentity: 'identity:delta', providerFingerprint: VENDOR_C },
    ],
    [
      tierInventoryKey('deep-epsilon', 1),
      { modelIdentity: 'identity:epsilon', providerFingerprint: VENDOR_C },
    ],
    [
      tierInventoryKey('verifier-beta', 1),
      { modelIdentity: 'identity:beta', providerFingerprint: VENDOR_B },
    ],
    [
      tierInventoryKey('verifier-beta-fb', 1),
      { modelIdentity: 'identity:beta-fb', providerFingerprint: VENDOR_B },
    ],
    // Different aliases pointing to the same canonical identity as deep-alpha.
    [
      tierInventoryKey('verifier-alpha-alias', 1),
      { modelIdentity: 'identity:alpha', providerFingerprint: VENDOR_A },
    ],
    [
      tierInventoryKey('verifier-alpha-alt-vendor', 1),
      { modelIdentity: 'identity:alpha', providerFingerprint: VENDOR_B },
    ],
    // Distinct canonical identity sharing vendor A with deep-alpha.
    [
      tierInventoryKey('verifier-alpha-sibling', 1),
      { modelIdentity: 'identity:alpha-sibling', providerFingerprint: VENDOR_A },
    ],
  ]);

  const rowsByKey = new Map<string, TierReadbackStoreMapping>();
  for (const row of [...v1, ...v2, ...v3]) {
    rowsByKey.set(JSON.stringify([row.stored.id, row.stored.version]), row.stored);
  }

  const getTierMapping = vi.fn(
    async (tenant: string, reference: { readonly id: string; readonly version: number }) => {
      if (tenant !== TENANT) return null;
      return rowsByKey.get(JSON.stringify([reference.id, reference.version])) ?? null;
    },
  );
  const store: TierMappingReadStore = { getTierMapping };

  const readVersion = (revisions: readonly StoredRevision[]) =>
    validateTierReadback(
      {
        tenant: TENANT,
        mappings: revisions.map((item) => item.mapping),
        inventory,
        vendorPairs: [...VENDOR_PAIRS],
      },
      store,
    );

  return { v1, v2, v3, inventory, rowsByKey, getTierMapping, store, readVersion };
}

describe('coordinated deep and verifier promotion audit replay', () => {
  it('validates three pinned snapshots, checks exact audit diffs, and reproduces v1 after rollover', async () => {
    const fixture = createFixture();

    const snap1 = await fixture.readVersion(fixture.v1);
    const snap2 = await fixture.readVersion(fixture.v2);
    const snap3 = await fixture.readVersion(fixture.v3);

    // Every valid snapshot passes pool independence directly as well as inside readback.
    for (const snap of [snap1, snap2, snap3]) {
      expect(() =>
        validateIndependentPools(
          snap.tiers.map((tier) => ({
            tier: tier.tier,
            members: tier.members.map(({ modelIdentity, providerFingerprint }) => ({
              modelIdentity,
              providerFingerprint,
            })),
          })),
          [...VENDOR_PAIRS],
        ),
      ).not.toThrow();
    }

    // v1 -> v2: deep promotes deep-gamma, displaces deep-alpha, and reorders remaining fallbacks.
    const diff12 = projectTierReadbackAuditDiff(snap1, snap2, { sameMappingScope: true });
    expect(diff12.tiers.map((tier) => tier.tier)).toEqual([...TIERS].sort());
    expect(JSON.stringify(diff12)).not.toContain('providerFingerprint');
    expect(diff12.tiers.find((tier) => tier.tier === 'deep')).toEqual({
      tier: 'deep',
      oldMapping: { id: 'deep-mapping', version: 1 },
      newMapping: { id: 'deep-mapping', version: 2 },
      oldPool: { id: 'deep-pool', version: 10 },
      newPool: { id: 'deep-pool', version: 20 },
      membership: 'changed',
      primary: {
        changed: true,
        old: { modelId: 'deep-alpha', modelVersion: 1, modelIdentity: 'identity:alpha' },
        new: { modelId: 'deep-gamma', modelVersion: 1, modelIdentity: 'identity:gamma' },
      },
      fallbacks: {
        added: [],
        removed: [{ modelId: 'deep-gamma', modelVersion: 1, modelIdentity: 'identity:gamma' }],
        orderChanged: true,
      },
      revisionOnly: false,
    });
    expect(diff12.tiers.find((tier) => tier.tier === 'verifier')).toMatchObject({
      membership: 'unchanged',
      primary: { changed: false },
      fallbacks: { added: [], removed: [], orderChanged: false },
      revisionOnly: true,
    });
    for (const tierName of ['router', 'standard', 'remediation'] as const) {
      expect(diff12.tiers.find((tier) => tier.tier === tierName)).toMatchObject({
        membership: 'unchanged',
        primary: { changed: false },
        fallbacks: { added: [], removed: [], orderChanged: false },
        revisionOnly: true,
      });
    }

    // v2 -> v3: deep is revision-only; verifier receives displaced deep-alpha as its new primary.
    const diff23 = projectTierReadbackAuditDiff(snap2, snap3, { sameMappingScope: true });
    expect(JSON.stringify(diff23)).not.toContain('providerFingerprint');
    expect(diff23.tiers.find((tier) => tier.tier === 'deep')).toMatchObject({
      oldMapping: { id: 'deep-mapping', version: 2 },
      newMapping: { id: 'deep-mapping', version: 3 },
      oldPool: { id: 'deep-pool', version: 20 },
      newPool: { id: 'deep-pool', version: 30 },
      membership: 'unchanged',
      primary: { changed: false },
      fallbacks: { added: [], removed: [], orderChanged: false },
      revisionOnly: true,
    });
    expect(diff23.tiers.find((tier) => tier.tier === 'verifier')).toEqual({
      tier: 'verifier',
      oldMapping: { id: 'verifier-mapping', version: 2 },
      newMapping: { id: 'verifier-mapping', version: 3 },
      oldPool: { id: 'verifier-pool', version: 20 },
      newPool: { id: 'verifier-pool', version: 30 },
      membership: 'changed',
      primary: {
        changed: true,
        old: { modelId: 'verifier-beta', modelVersion: 1, modelIdentity: 'identity:beta' },
        new: { modelId: 'deep-alpha', modelVersion: 1, modelIdentity: 'identity:alpha' },
      },
      fallbacks: {
        added: [{ modelId: 'verifier-beta', modelVersion: 1, modelIdentity: 'identity:beta' }],
        removed: [],
        orderChanged: false,
      },
      revisionOnly: false,
    });

    // v1 -> v3: combined view reflects both coordinated changes.
    const diff13 = projectTierReadbackAuditDiff(snap1, snap3, { sameMappingScope: true });
    expect(JSON.stringify(diff13)).not.toContain('providerFingerprint');
    expect(diff13.tiers.find((tier) => tier.tier === 'deep')).toMatchObject({
      oldMapping: { id: 'deep-mapping', version: 1 },
      newMapping: { id: 'deep-mapping', version: 3 },
      oldPool: { id: 'deep-pool', version: 10 },
      newPool: { id: 'deep-pool', version: 30 },
      membership: 'changed',
      primary: {
        changed: true,
        old: { modelId: 'deep-alpha', modelVersion: 1, modelIdentity: 'identity:alpha' },
        new: { modelId: 'deep-gamma', modelVersion: 1, modelIdentity: 'identity:gamma' },
      },
      fallbacks: {
        added: [],
        removed: [{ modelId: 'deep-gamma', modelVersion: 1, modelIdentity: 'identity:gamma' }],
        orderChanged: true,
      },
      revisionOnly: false,
    });
    expect(diff13.tiers.find((tier) => tier.tier === 'verifier')).toMatchObject({
      oldMapping: { id: 'verifier-mapping', version: 1 },
      newMapping: { id: 'verifier-mapping', version: 3 },
      oldPool: { id: 'verifier-pool', version: 10 },
      newPool: { id: 'verifier-pool', version: 30 },
      membership: 'changed',
      primary: {
        changed: true,
        old: { modelId: 'verifier-beta', modelVersion: 1, modelIdentity: 'identity:beta' },
        new: { modelId: 'deep-alpha', modelVersion: 1, modelIdentity: 'identity:alpha' },
      },
      fallbacks: {
        added: [{ modelId: 'verifier-beta', modelVersion: 1, modelIdentity: 'identity:beta' }],
        removed: [],
        orderChanged: false,
      },
      revisionOnly: false,
    });

    // Reordering input tier arrays yields an identical audit diff.
    const diff13Reordered = projectTierReadbackAuditDiff(
      { ...snap1, tiers: [...snap1.tiers].reverse() },
      { ...snap3, tiers: [...snap3.tiers].reverse() },
      { sameMappingScope: true },
    );
    expect(diff13Reordered).toEqual(diff13);

    // Replaying v1 after rollover reproduces the exact original snapshot without store mutation.
    const replayed1 = await fixture.readVersion(fixture.v1);
    expect(replayed1).toEqual(snap1);
    expect(fixture.getTierMapping.mock.calls).toEqual(
      [...fixture.v1, ...fixture.v2, ...fixture.v3, ...fixture.v1].map(({ mapping }) => [
        TENANT,
        { id: mapping.id, version: mapping.version },
      ]),
    );
  });

  it('rejects a mixed revision reusing the same canonical identity even under different aliases', async () => {
    const fixture = createFixture();
    const baselineV1 = await fixture.readVersion(fixture.v1);

    // Mixing deep@v1 with verifier@v3 puts deep-alpha (identity:alpha) on both sides.
    const mixedDirect = fixture.v1.map((item) =>
      item.mapping.tier === 'verifier'
        ? fixture.v3.find((r) => r.mapping.tier === 'verifier')!
        : item,
    );
    await expect(fixture.readVersion(mixedDirect)).rejects.toThrow(
      'Invalid independent tier pools',
    );

    // Same canonical identity under a different alias and even a different vendor fingerprint.
    for (const aliasId of ['verifier-alpha-alias', 'verifier-alpha-alt-vendor'] as const) {
      const aliasedRevision = buildRevision('verifier', 4, 40, [
        member(aliasId),
        member('verifier-beta'),
      ]);
      const localRows = new Map(fixture.rowsByKey);
      localRows.set(
        JSON.stringify([aliasedRevision.stored.id, aliasedRevision.stored.version]),
        aliasedRevision.stored,
      );
      const localStore: TierMappingReadStore = {
        getTierMapping: async (tenant, reference) =>
          tenant === TENANT
            ? (localRows.get(JSON.stringify([reference.id, reference.version])) ?? null)
            : null,
      };
      const mixedAliased = fixture.v1.map((item) =>
        item.mapping.tier === 'verifier' ? aliasedRevision : item,
      );

      await expect(
        validateTierReadback(
          {
            tenant: TENANT,
            mappings: mixedAliased.map((item) => item.mapping),
            inventory: fixture.inventory,
            vendorPairs: [...VENDOR_PAIRS],
          },
          localStore,
        ),
      ).rejects.toThrow('Invalid independent tier pools');

      expect(() =>
        validateIndependentPools(
          [
            {
              tier: 'deep',
              members: [{ modelIdentity: 'identity:alpha', providerFingerprint: VENDOR_A }],
            },
            {
              tier: 'verifier',
              members: [
                {
                  modelIdentity: 'identity:alpha',
                  providerFingerprint:
                    aliasId === 'verifier-alpha-alt-vendor' ? VENDOR_B : VENDOR_A,
                },
              ],
            },
          ],
          [...VENDOR_PAIRS],
        ),
      ).toThrow('Invalid independent tier pools');
    }

    // Refused mixed revisions do not disturb the pinned v1 snapshot in the store.
    await expect(fixture.readVersion(fixture.v1)).resolves.toEqual(baselineV1);
  });

  it('rejects a separate same-vendor conflict with distinct canonical identities', async () => {
    const fixture = createFixture();
    const baselineV1 = await fixture.readVersion(fixture.v1);

    const sameVendorVerifier = buildRevision('verifier', 5, 50, [
      member('verifier-alpha-sibling'),
      member('verifier-beta'),
    ]);
    const localRows = new Map(fixture.rowsByKey);
    localRows.set(
      JSON.stringify([sameVendorVerifier.stored.id, sameVendorVerifier.stored.version]),
      sameVendorVerifier.stored,
    );
    const localStore: TierMappingReadStore = {
      getTierMapping: async (tenant, reference) =>
        tenant === TENANT
          ? (localRows.get(JSON.stringify([reference.id, reference.version])) ?? null)
          : null,
    };
    const conflicting = fixture.v1.map((item) =>
      item.mapping.tier === 'verifier' ? sameVendorVerifier : item,
    );

    await expect(
      validateTierReadback(
        {
          tenant: TENANT,
          mappings: conflicting.map((item) => item.mapping),
          inventory: fixture.inventory,
          vendorPairs: [...VENDOR_PAIRS],
        },
        localStore,
      ),
    ).rejects.toThrow('Invalid independent tier pools');

    // Distinct identities pass only when no cross-tier vendor independence pair is required.
    const distinctPools = [
      {
        tier: 'deep',
        members: [{ modelIdentity: 'identity:alpha', providerFingerprint: VENDOR_A }],
      },
      {
        tier: 'verifier',
        members: [{ modelIdentity: 'identity:alpha-sibling', providerFingerprint: VENDOR_A }],
      },
    ];
    expect(() => validateIndependentPools(distinctPools, [])).not.toThrow();
    expect(() => validateIndependentPools(distinctPools, [...VENDOR_PAIRS])).toThrow(
      'Invalid independent tier pools',
    );

    // Original v1 snapshot remains reproducible after the rejected check.
    await expect(fixture.readVersion(fixture.v1)).resolves.toEqual(baselineV1);
  });
});
