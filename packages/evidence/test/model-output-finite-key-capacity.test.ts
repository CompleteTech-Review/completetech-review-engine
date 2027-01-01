import { describe, expect, it } from 'vitest';
import { compareModelOutputFiniteKeyCapacity } from '../src/model-output-finite-key-capacity.js';

const schema = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...extra,
});
const dictionary = (extra: Record<string, unknown> = {}) =>
  schema({}, { propertyNames: { enum: ['a', 'b'] }, ...extra });
const impossible = (path: string[], requiredCount: number, possibleCount: number) => ({
  code: 'impossible-key-capacity',
  path,
  requiredCount,
  possibleCount,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard finite property name capacity', () => {
  it('reports newly impossible minProperties when demand exceeds finite enum capacity', () => {
    expect(
      compareModelOutputFiniteKeyCapacity(
        dictionary({ minProperties: 1 }),
        dictionary({ minProperties: 3 }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [impossible([], 3, 2)],
    });
  });

  it('accepts equality and does not report when one fewer key is required', () => {
    expect(
      compareModelOutputFiniteKeyCapacity(
        schema({}, { propertyNames: { enum: ['a', 'b'] }, minProperties: 1 }),
        schema({}, { propertyNames: { enum: ['a', 'b'] }, minProperties: 2 }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('counts unique enum strings after supported length constraints, including non-ASCII names', () => {
    const before = schema(
      {},
      { propertyNames: { enum: ['éé', '你好', 'a', 'a'] }, minProperties: 2 },
    );
    const after = schema(
      {},
      { propertyNames: { enum: ['éé', '你好', 'a', 'a'], minLength: 2 }, minProperties: 3 },
    );
    expect(compareModelOutputFiniteKeyCapacity(before, after).diagnostics).toEqual([
      impossible([], 3, 2),
    ]);
  });

  it('intersects a closed property list but does not count optional properties as required', () => {
    const before = schema(
      { a: { type: 'string' }, b: { type: 'string' } },
      {
        propertyNames: { enum: ['a', 'b', 'c'] },
        minProperties: 2,
      },
    );
    const after = schema(
      { a: { type: 'string' } },
      {
        propertyNames: { enum: ['a', 'b', 'c'] },
        additionalProperties: false,
        minProperties: 2,
      },
    );
    expect(compareModelOutputFiniteKeyCapacity(before, after).diagnostics).toEqual([
      impossible([], 2, 1),
    ]);
  });

  it('does not infer a finite capacity for an open dictionary without propertyNames enum', () => {
    expect(
      compareModelOutputFiniteKeyCapacity(
        schema({ a: { type: 'string' } }, { minProperties: 8 }),
        schema({ a: { type: 'string' } }, { minProperties: 9 }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('preserves nested object paths', () => {
    expect(
      compareModelOutputFiniteKeyCapacity(
        schema({ nested: dictionary({ minProperties: 1 }) }),
        schema({ nested: dictionary({ minProperties: 3 }) }),
      ).diagnostics,
    ).toEqual([impossible(['nested'], 3, 2)]);
  });

  it('returns inconclusive for unsupported patterns and composition', () => {
    const baseline = dictionary();
    for (const candidate of [
      schema({}, { propertyNames: { enum: ['a'], pattern: '^a$' }, minProperties: 2 }),
      schema({}, { propertyNames: { enum: ['a'] }, allOf: [{ minProperties: 2 }] }),
    ]) {
      expect(compareModelOutputFiniteKeyCapacity(baseline, candidate)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
