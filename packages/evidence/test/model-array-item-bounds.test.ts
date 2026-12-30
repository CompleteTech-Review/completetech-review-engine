import { describe, expect, it } from 'vitest';
import { compareModelArrayItemBounds } from '../src/model-array-item-bounds.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (item: Record<string, unknown>, limits: Record<string, unknown> = {}) => ({
  type: 'array',
  items: item,
  ...limits,
});
const number = (constraints: Record<string, unknown> = {}) => ({ type: 'number', ...constraints });
const integer = (constraints: Record<string, unknown> = {}) => ({
  type: 'integer',
  ...constraints,
});

describe('ModelGuard numeric array item bounds', () => {
  it('reports increased minima, exclusive equal endpoints, reduced maxima, and added limits', () => {
    const result = compareModelArrayItemBounds(
      schema({
        values: array(number({ minimum: 0, maximum: 10 })),
        oldUnbounded: array(integer()),
        equal: array(number({ minimum: 2 })),
      }),
      schema({
        values: array(number({ minimum: 3, maximum: 8 })),
        oldUnbounded: array(integer({ exclusiveMinimum: -1 })),
        equal: array(number({ exclusiveMinimum: 2 })),
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'tightened-minimum',
        path: ['equal', '$item'],
        beforeBound: { value: 2, exclusive: false },
        afterBound: { value: 2, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['oldUnbounded', '$item'],
        afterBound: { value: -1, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-maximum',
        path: ['values', '$item'],
        beforeBound: { value: 10, exclusive: false },
        afterBound: { value: 8, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['values', '$item'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: 3, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores removed bounds, relaxed limits, array length changes, and nonnumeric sibling arrays', () => {
    expect(
      compareModelArrayItemBounds(
        schema({
          values: array(number({ minimum: 2, maximum: 8 }), { minItems: 2, maxItems: 5 }),
          names: array({ type: 'string' }),
        }),
        schema({
          values: array(number({ minimum: 1 }), { minItems: 0, maxItems: 9 }),
          names: array({ type: 'string' }, { minItems: 4 }),
        }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('preserves nested paths and keeps unrelated sibling arrays independent', () => {
    const before = schema({
      group: schema({ samples: array(number({ minimum: 0 })) }),
      other: array(integer()),
    });
    const after = schema({
      group: schema({ samples: array(number({ minimum: 1 })) }),
      other: array(integer()),
    });
    expect(compareModelArrayItemBounds(before, after).diagnostics).toEqual([
      {
        code: 'tightened-minimum',
        path: ['group', 'samples', '$item'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: 1, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for contradictory schemas and incompatible item types', () => {
    const baseline = schema({ values: array(number()), other: array({ type: 'string' }) });
    for (const candidate of [
      schema({
        values: array(number({ minimum: 4, maximum: 3 })),
        other: array({ type: 'string' }),
      }),
      schema({ values: array({ type: 'string' }), other: array({ type: 'string' }) }),
    ])
      expect(compareModelArrayItemBounds(baseline, candidate).status).toBe('inconclusive');
  });

  it('rejects tuples, references, and oversized graphs', () => {
    const valid = schema({ values: array(number()) });
    expect(
      compareModelArrayItemBounds(valid, schema({ values: { type: 'array', items: [number()] } }))
        .status,
    ).toBe('inconclusive');
    expect(
      compareModelArrayItemBounds(valid, schema({ values: array({ $ref: '#/$defs/Value' }) }))
        .status,
    ).toBe('inconclusive');
    const tooWide = schema(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array(number())])),
    );
    expect(() => compareModelArrayItemBounds(valid, tooWide)).toThrow('invalid or oversized input');
  });
});
