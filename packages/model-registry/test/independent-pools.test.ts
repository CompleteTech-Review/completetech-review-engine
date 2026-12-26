import { describe, expect, it } from 'vitest';
import { validateIndependentPools } from '../src/independence.js';

const a = `sha256:${'a'.repeat(64)}`;
const b = `sha256:${'b'.repeat(64)}`;
const pools = [
  {
    tier: 'deep',
    members: [
      { modelIdentity: 'one', providerFingerprint: a },
      { modelIdentity: 'two', providerFingerprint: a },
    ],
  },
  { tier: 'verifier', members: [{ modelIdentity: 'three', providerFingerprint: b }] },
];
const pairs = [{ first: 'deep', second: 'verifier' }];

describe('independent tier pools', () => {
  it('accepts when every cross-tier choice is independent', () => {
    expect(() => validateIndependentPools(pools, pairs)).not.toThrow();
    expect(() => validateIndependentPools(pools, [])).not.toThrow();
  });
  it('rejects an overlapping canonical identity even on a different provider', () => {
    expect(() =>
      validateIndependentPools(
        [
          pools[0]!,
          { tier: 'verifier', members: [{ modelIdentity: 'two', providerFingerprint: b }] },
        ],
        [],
      ),
    ).toThrow();
  });
  it('rejects any possible same-provider pair required to be independent', () => {
    expect(() =>
      validateIndependentPools(
        [
          pools[0]!,
          {
            tier: 'verifier',
            members: [
              { modelIdentity: 'three', providerFingerprint: b },
              { modelIdentity: 'four', providerFingerprint: a },
            ],
          },
        ],
        pairs,
      ),
    ).toThrow();
  });
  it('rejects empty, ambiguous, malformed, and missing inputs', () => {
    expect(() => validateIndependentPools([], [])).toThrow();
    expect(() => validateIndependentPools([{ tier: 'deep', members: [] }], [])).toThrow();
    expect(() => validateIndependentPools([pools[0]!, pools[0]!], [])).toThrow();
    expect(() => validateIndependentPools(pools, [{ first: 'deep', second: 'missing' }])).toThrow();
    expect(() => validateIndependentPools(pools, [{ first: 'deep', second: 'deep' }])).toThrow();
    expect(() =>
      validateIndependentPools(
        [{ tier: 'deep', members: [{ modelIdentity: 'one', providerFingerprint: 'unknown' }] }],
        [],
      ),
    ).toThrow();
  });
  it('does not change supplied data', () => {
    const before = JSON.stringify(pools);
    validateIndependentPools(pools, pairs);
    expect(JSON.stringify(pools)).toBe(before);
  });
});
