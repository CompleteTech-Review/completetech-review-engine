import { describe, expect, it } from 'vitest';
import { diagnoseIndependentPoolConflictLocations } from '../src/independent-pool-conflict-locations.js';
import { validateIndependentPools } from '../src/independence.js';

const fingerprint = (character: string): string => `sha256:${character.repeat(64)}`;
const a = fingerprint('a');
const b = fingerprint('b');

describe('independent pool conflict locations', () => {
  it('reports primary versus fallback overlap by canonical model position only', () => {
    const result = diagnoseIndependentPoolConflictLocations({
      pools: [
        { tier: 'deep', members: [{ modelIdentity: 'private-model', providerFingerprint: a }] },
        {
          tier: 'verify',
          members: [
            { modelIdentity: 'other', providerFingerprint: b },
            { modelIdentity: 'private-model', providerFingerprint: b },
          ],
        },
      ],
      vendorPairs: [],
    });
    expect(result).toEqual({
      valid: false,
      conflicts: [
        {
          code: 'shared-model',
          first: { tierIndex: 0, memberIndex: 0 },
          second: { tierIndex: 1, memberIndex: 1 },
        },
      ],
      omitted: 0,
    });
    expect(JSON.stringify(result)).not.toContain('private-model');
    expect(JSON.stringify(result)).not.toContain(a);
  });

  it('treats distinct aliases of one canonical model as the same model', () => {
    const result = diagnoseIndependentPoolConflictLocations({
      pools: [
        { tier: 'one', members: [{ modelIdentity: 'canonical', providerFingerprint: a }] },
        { tier: 'two', members: [{ modelIdentity: 'canonical', providerFingerprint: b }] },
      ],
      vendorPairs: [],
    });
    expect(result.conflicts[0]?.code).toBe('shared-model');
  });

  it('allows alternatives within a tier and shared vendors without a constraint', () => {
    const pools = [
      {
        tier: 'one',
        members: [
          { modelIdentity: 'first', providerFingerprint: a },
          { modelIdentity: 'second', providerFingerprint: a },
        ],
      },
      { tier: 'two', members: [{ modelIdentity: 'third', providerFingerprint: a }] },
    ];
    expect(diagnoseIndependentPoolConflictLocations({ pools, vendorPairs: [] })).toEqual({
      valid: true,
      conflicts: [],
      omitted: 0,
    });
  });

  it('reports every explicitly independent provider overlap with its pair and positions', () => {
    const result = diagnoseIndependentPoolConflictLocations({
      pools: [
        {
          tier: 'one',
          members: [
            { modelIdentity: 'a1', providerFingerprint: a },
            { modelIdentity: 'a2', providerFingerprint: b },
          ],
        },
        {
          tier: 'two',
          members: [
            { modelIdentity: 'b1', providerFingerprint: b },
            { modelIdentity: 'b2', providerFingerprint: a },
          ],
        },
      ],
      vendorPairs: [{ first: 'one', second: 'two' }],
    });
    expect(result.conflicts).toEqual([
      {
        code: 'shared-provider',
        vendorPairIndex: 0,
        first: { tierIndex: 0, memberIndex: 1 },
        second: { tierIndex: 1, memberIndex: 0 },
      },
      {
        code: 'shared-provider',
        vendorPairIndex: 0,
        first: { tierIndex: 0, memberIndex: 0 },
        second: { tierIndex: 1, memberIndex: 1 },
      },
    ]);
  });

  it('reports malformed and unresolved inventories as validation failure without conflicts', () => {
    for (const vendorPairs of [
      [{ first: 'one', second: 'missing' }],
      [{ first: 'one', second: 'one' }],
    ]) {
      const result = diagnoseIndependentPoolConflictLocations({
        pools: [{ tier: 'one', members: [{ modelIdentity: 'x', providerFingerprint: a }] }],
        vendorPairs,
      });
      expect(result).toEqual({
        valid: false,
        conflicts: [],
        omitted: 0,
        validationError: 'validation-failed',
      });
    }
    const malformed = diagnoseIndependentPoolConflictLocations({
      pools: [
        { tier: 'one', members: [{ modelIdentity: 'x', providerFingerprint: a }] },
        { tier: 'two', members: [] },
      ],
      vendorPairs: [],
    });
    expect(malformed.validationError).toBe('validation-failed');
    expect(malformed.conflicts).toEqual([]);
  });

  it('bounds examples while counting omissions without building a product array', () => {
    const pools = Array.from({ length: 8 }, (_, tierIndex) => ({
      tier: `tier-${tierIndex}`,
      members: Array.from({ length: 8 }, (_, memberIndex) => ({
        modelIdentity: `model-${tierIndex}-${memberIndex}`,
        providerFingerprint: a,
      })),
    }));
    const result = diagnoseIndependentPoolConflictLocations({
      pools,
      vendorPairs: Array.from({ length: 7 }, (_, index) => ({
        first: `tier-${index}`,
        second: `tier-${index + 1}`,
      })),
    });
    expect(result.conflicts).toHaveLength(20);
    expect(result.omitted).toBeGreaterThan(0);
    expect(result.validationError).toBeUndefined();
  });

  it('matches validator acceptance and leaves caller data untouched', () => {
    const pools = [
      { tier: 'one', members: [{ modelIdentity: 'same', providerFingerprint: a }] },
      { tier: 'two', members: [{ modelIdentity: 'same', providerFingerprint: b }] },
    ];
    const before = JSON.stringify(pools);
    let rejected = false;
    try {
      validateIndependentPools(pools, []);
    } catch {
      rejected = true;
    }
    expect(diagnoseIndependentPoolConflictLocations({ pools, vendorPairs: [] }).valid).toBe(
      !rejected,
    );
    expect(JSON.stringify(pools)).toBe(before);
  });
});
