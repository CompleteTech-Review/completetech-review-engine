import { describe, expect, it } from 'vitest';
import { validateIndependentPools, validateIndependentVotes } from '../src/independence.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;

describe('independence validation captures caller values once', () => {
  it('rejects a shared vote model from its first model identity observations', () => {
    let identityReads = 0;
    const secondVote = {
      tier: 'verifier',
      get modelIdentity() {
        return identityReads++ === 0 ? 'model-shared' : 'model-distinct';
      },
      providerFingerprint: vendorB,
    };
    expect(() =>
      validateIndependentVotes(
        [{ tier: 'deep', modelIdentity: 'model-shared', providerFingerprint: vendorA }, secondVote],
        [],
      ),
    ).toThrow('Invalid independent vote selections');
    expect(identityReads).toBe(1);
  });

  it('uses the first provider observation after validating its format', () => {
    let reads = 0;
    const secondVote = {
      tier: 'verifier',
      modelIdentity: 'model-b',
      get providerFingerprint() {
        return reads++ === 0 ? vendorA : vendorB;
      },
    };
    expect(() =>
      validateIndependentVotes(
        [{ tier: 'deep', modelIdentity: 'model-a', providerFingerprint: vendorA }, secondVote],
        [{ first: 'deep', second: 'verifier' }],
      ),
    ).toThrow('Invalid independent vote selections');
    expect(reads).toBe(1);
  });

  it('uses the first required pair observation for vote and pool checks', () => {
    const redirectedPair = () => {
      let reads = 0;
      return {
        get first() {
          return reads++ === 0 ? 'deep' : 'deep';
        },
        get second() {
          return reads < 2 ? 'verifier' : 'other';
        },
      };
    };
    const votes = [
      { tier: 'deep', modelIdentity: 'model-a', providerFingerprint: vendorA },
      { tier: 'verifier', modelIdentity: 'model-b', providerFingerprint: vendorA },
      { tier: 'other', modelIdentity: 'model-c', providerFingerprint: vendorB },
    ];
    expect(() => validateIndependentVotes(votes, [redirectedPair()])).toThrow(
      'Invalid independent vote selections',
    );
    expect(() =>
      validateIndependentPools(
        votes.map(({ tier, modelIdentity, providerFingerprint }) => ({
          tier,
          members: [{ modelIdentity, providerFingerprint }],
        })),
        [redirectedPair()],
      ),
    ).toThrow('Invalid independent tier pools');
  });

  it('checks pool member identity and provider observations, including fallback-only conflicts', () => {
    let identityReads = 0;
    const changingIdentity = {
      get modelIdentity() {
        return identityReads++ === 0 ? 'model-shared' : 'model-distinct';
      },
      providerFingerprint: vendorB,
    };
    expect(() =>
      validateIndependentPools(
        [
          {
            tier: 'deep',
            members: [{ modelIdentity: 'model-shared', providerFingerprint: vendorA }],
          },
          { tier: 'verifier', members: [changingIdentity] },
        ],
        [],
      ),
    ).toThrow('Invalid independent tier pools');
    expect(identityReads).toBe(1);

    let providerReads = 0;
    const changingProvider = {
      modelIdentity: 'fallback-model',
      get providerFingerprint() {
        return providerReads++ === 0 ? vendorB : vendorC;
      },
    };
    expect(() =>
      validateIndependentPools(
        [
          {
            tier: 'deep',
            members: [
              { modelIdentity: 'primary-model', providerFingerprint: vendorA },
              changingProvider,
            ],
          },
          {
            tier: 'verifier',
            members: [{ modelIdentity: 'verify-model', providerFingerprint: vendorB }],
          },
        ],
        [{ first: 'deep', second: 'verifier' }],
      ),
    ).toThrow('Invalid independent tier pools');
    expect(providerReads).toBe(1);
  });

  it('allows repeated model aliases within a pool and unrelated vendor pairs', () => {
    expect(() =>
      validateIndependentPools(
        [
          {
            tier: 'deep',
            members: [
              { modelIdentity: 'same-model', providerFingerprint: vendorA },
              { modelIdentity: 'same-model', providerFingerprint: vendorA },
            ],
          },
          {
            tier: 'verifier',
            members: [{ modelIdentity: 'verify-model', providerFingerprint: vendorB }],
          },
          {
            tier: 'audit',
            members: [{ modelIdentity: 'audit-model', providerFingerprint: vendorC }],
          },
        ],
        [
          { first: 'deep', second: 'verifier' },
          { first: 'verifier', second: 'audit' },
        ],
      ),
    ).not.toThrow();
  });
});
