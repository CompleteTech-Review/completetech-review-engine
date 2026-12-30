import { describe, expect, it } from 'vitest';
import {
  compareCacheKeyPartitionLoss,
  type CacheKeyDefinition,
  type CacheKeyInventory,
} from '../src/cache-key-partition-loss.js';

const definition = (overrides: Partial<CacheKeyDefinition> = {}): CacheKeyDefinition => ({
  cacheIdentity: 'response-cache',
  operationIdentity: 'get-catalog',
  variantIdentity: 'by-locale',
  requiredDimensions: ['locale', 'currency'],
  keyComponents: ['locale', 'currency', 'product-id'],
  partitionDimensions: [],
  ...overrides,
});
const inventory = (definitions: readonly CacheKeyDefinition[]): CacheKeyInventory => ({
  status: 'complete',
  definitions,
});
const compare = (before: readonly CacheKeyDefinition[], after: readonly CacheKeyDefinition[]) =>
  compareCacheKeyPartitionLoss({ before: inventory(before), after: inventory(after) });

describe('cache key partition loss', () => {
  it('tracks two variants separately when they share a field', () => {
    const a = definition({ variantIdentity: 'by-locale', keyComponents: ['locale', 'product-id'] });
    const b = definition({
      variantIdentity: 'by-currency',
      requiredDimensions: ['currency'],
      keyComponents: ['currency', 'product-id'],
    });
    const result = compare([a, b], [{ ...a, keyComponents: ['product-id'] }, b]);
    expect(result).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          variantIdentity: 'by-locale',
          dimensionIdentifier: 'locale',
          code: 'required-dimension-dropped',
        },
      ],
    });
  });

  it('counts dimensions retained in an enclosing partition and detects a newly dropped locale or currency', () => {
    const before = definition({
      keyComponents: ['locale', 'currency', 'item'],
      partitionDimensions: ['tenant'],
    });
    const after = definition({ keyComponents: ['item'], partitionDimensions: ['tenant'] });
    expect(compare([before], [after])).toMatchObject({
      status: 'compared',
      diagnostics: [{ dimensionIdentifier: 'currency' }, { dimensionIdentifier: 'locale' }],
    });
  });

  it('treats reordered components as unchanged and preserves an unchanged pre-existing omission', () => {
    const prior = definition({
      requiredDimensions: ['locale', 'currency', 'region'],
      keyComponents: ['locale', 'item'],
    });
    const next = { ...prior, keyComponents: ['item', 'locale'] };
    expect(compare([prior], [next])).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('keeps variant identity in the comparison key', () => {
    const before = definition({ variantIdentity: 'v1' });
    const after = definition({ variantIdentity: 'v2', keyComponents: ['item'] });
    expect(compare([before], [after])).toMatchObject({ status: 'compared', diagnostics: [] });
  });

  it('returns incomplete for unresolved dynamic composition or missing inventories', () => {
    expect(
      compare([definition({ unresolvedDynamicComposition: true })], [definition()]),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['before'],
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
    expect(
      compareCacheKeyPartitionLoss({ before: { status: 'omitted' }, after: inventory([]) }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['before'],
      diagnostics: [],
    });
  });

  it('rejects malformed and duplicate normalized definitions', () => {
    const one = definition();
    expect(() => compare([one, one], [one])).toThrow('invalid normalized cache key input');
    expect(() => compare([definition({ keyComponents: ['private value'] })], [])).toThrow(
      'invalid normalized cache key input',
    );
  });

  it('sorts diagnostics deterministically and emits identifiers without values', () => {
    const a = definition({ variantIdentity: 'a', keyComponents: ['locale', 'currency'] });
    const b = definition({ variantIdentity: 'b', keyComponents: ['locale', 'currency'] });
    const result = compare(
      [b, a],
      [
        { ...b, keyComponents: [] },
        { ...a, keyComponents: [] },
      ],
    );
    expect(result).toEqual(
      compare(
        [a, b],
        [
          { ...a, keyComponents: [] },
          { ...b, keyComponents: [] },
        ],
      ),
    );
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
