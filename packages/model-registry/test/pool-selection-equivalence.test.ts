import { describe, expect, it } from 'vitest';
import { validateAliasPoolMapping } from '../src/alias-pool-validation.js';
import {
  validateIndependentPools,
  validateIndependentVotes,
  type IndependentTierPool,
  type IndependentVendorPair,
} from '../src/independence.js';

const fingerprint = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;
const tiers = ['deep', 'review', 'audit'] as const;

function selections(pools: readonly IndependentTierPool[]) {
  return pools.reduce<{ tier: string; modelIdentity: string; providerFingerprint: string }[][]>(
    (partial, pool) =>
      partial.flatMap((prior) =>
        pool.members.map((member) => [...prior, { tier: pool.tier, ...member }]),
      ),
    [[]],
  );
}

function explicitCollision(
  votes: readonly { tier: string; modelIdentity: string; providerFingerprint: string }[],
  pairs: readonly IndependentVendorPair[],
): boolean {
  if (new Set(votes.map((vote) => vote.modelIdentity)).size !== votes.length) return true;
  return pairs.some((pair) => {
    const first = votes.find((vote) => vote.tier === pair.first)!;
    const second = votes.find((vote) => vote.tier === pair.second)!;
    return first.providerFingerprint === second.providerFingerprint;
  });
}

function throws(action: () => void): boolean {
  try {
    action();
    return false;
  } catch {
    return true;
  }
}

function generatedPools(tierCount: 2 | 3, fingerprintMask: number): IndependentTierPool[] {
  return tiers.slice(0, tierCount).map((tier, tierIndex) => ({
    tier,
    // Two aliases per tier intentionally share canonical identity only within their tier
    // in selected cases, and provider fingerprints vary independently of that identity.
    members: [0, 1].map((aliasIndex) => ({
      modelIdentity: `synthetic-model-${tierIndex}-${aliasIndex}`,
      providerFingerprint: fingerprint((fingerprintMask >> (tierIndex * 2 + aliasIndex)) & 1),
    })),
  }));
}

describe('pool selection equivalence', () => {
  it('matches every selectable combination for bounded synthetic two- and three-tier pools', () => {
    let cases = 0;
    for (const tierCount of [2, 3] as const) {
      const bitCount = tierCount * 2;
      for (let mask = 0; mask < 2 ** bitCount; mask += 1) {
        const pools = generatedPools(tierCount, mask);
        const orderedPairs = tiers.slice(0, tierCount - 1).map((tier, index) => ({
          first: tier,
          second: tiers[index + 1]!,
        }));
        const pairSets = [
          [],
          orderedPairs,
          orderedPairs.map(({ first, second }) => ({ first: second, second: first })),
          [
            { first: 'deep', second: 'audit' },
            { first: 'audit', second: 'deep' },
          ].filter(
            (pair) => tierCount === 3 || (pair.first !== 'audit' && pair.second !== 'audit'),
          ),
        ];

        for (const pairs of pairSets) {
          const expectedReject = selections(pools).some((votes) => explicitCollision(votes, pairs));
          expect(throws(() => validateIndependentPools(pools, pairs))).toBe(expectedReject);
          for (const votes of selections(pools)) {
            expect(throws(() => validateIndependentVotes(votes, pairs))).toBe(
              explicitCollision(votes, pairs),
            );
          }
          cases += 1;
        }
      }
    }
    expect(cases).toBeGreaterThan(100);
  });

  it('matches explicit hand-calculated identity and provider collision examples', () => {
    const handPools: IndependentTierPool[] = [
      {
        tier: 'deep',
        members: [
          { modelIdentity: 'synthetic-alpha', providerFingerprint: fingerprint(1) },
          { modelIdentity: 'synthetic-alpha', providerFingerprint: fingerprint(2) },
        ],
      },
      {
        tier: 'review',
        members: [
          { modelIdentity: 'synthetic-beta', providerFingerprint: fingerprint(4) },
          { modelIdentity: 'synthetic-gamma', providerFingerprint: fingerprint(2) },
        ],
      },
    ];
    const requiredPair = [{ first: 'deep', second: 'review' }];

    // Two aliases of one model share a tier; only fallback-to-fallback shares a provider.
    expect(() => validateIndependentPools(handPools, requiredPair)).toThrow();
    expect(() => validateIndependentPools(handPools, [])).not.toThrow();
    expect(selections(handPools)).toHaveLength(4);
    expect(
      selections(handPools).filter((votes) => explicitCollision(votes, requiredPair)),
    ).toHaveLength(1);

    const identityCollision: IndependentTierPool[] = [
      handPools[0]!,
      {
        tier: 'review',
        members: [{ modelIdentity: 'synthetic-alpha', providerFingerprint: fingerprint(3) }],
      },
    ];
    expect(() => validateIndependentPools(identityCollision, [])).toThrow();
    expect(() => validateIndependentVotes(selections(identityCollision)[0]!, [])).toThrow();
  });

  it('is invariant to tier, member, and vendor-pair order', () => {
    const pools = generatedPools(3, 0b001001);
    const pairs = [
      { first: 'deep', second: 'audit' },
      { first: 'review', second: 'deep' },
    ];
    const expectedReject = throws(() => validateIndependentPools(pools, pairs));
    const variants = [
      [pools[2]!, pools[1]!, pools[0]!],
      pools.map((pool) => ({ ...pool, members: [...pool.members].reverse() })),
    ];
    for (const variant of variants) {
      expect(throws(() => validateIndependentPools(variant, [...pairs].reverse()))).toBe(
        expectedReject,
      );
    }
  });

  it('checks equivalent synthetic alias snapshots through the alias validator', () => {
    const snapshot = [
      {
        alias: 'deep-a',
        model: 'synthetic/deep-a',
        modelIdentity: 'canon-a',
        providerFingerprint: fingerprint(1),
        capabilities: { streaming: true, structuredOutput: true },
      },
      {
        alias: 'deep-b',
        model: 'synthetic/deep-b',
        modelIdentity: 'canon-b',
        providerFingerprint: fingerprint(1),
        capabilities: { streaming: true, structuredOutput: true },
      },
      {
        alias: 'review-a',
        model: 'synthetic/review-a',
        modelIdentity: 'canon-c',
        providerFingerprint: fingerprint(2),
        capabilities: { streaming: true, structuredOutput: true },
      },
      {
        alias: 'review-b',
        model: 'synthetic/review-b',
        modelIdentity: 'canon-d',
        providerFingerprint: fingerprint(2),
        capabilities: { streaming: true, structuredOutput: true },
      },
    ];
    const input = {
      tiers: [
        { tier: 'deep', primary: 'deep-a', fallbacks: ['deep-b'] },
        { tier: 'review', primary: 'review-a', fallbacks: ['review-b'] },
      ],
      requirements: [],
      snapshot,
      vendorPairs: [{ first: 'deep', second: 'review' }],
    };
    expect(() => validateAliasPoolMapping(input)).not.toThrow();
    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot: snapshot.map((entry) =>
          entry.alias === 'review-b' ? { ...entry, providerFingerprint: fingerprint(1) } : entry,
        ),
      }),
    ).toThrow();
    expect(() =>
      validateAliasPoolMapping({
        ...input,
        snapshot: snapshot.map((entry) =>
          entry.alias === 'review-a' ? { ...entry, modelIdentity: 'canon-a' } : entry,
        ),
      }),
    ).toThrow();
  });
});
