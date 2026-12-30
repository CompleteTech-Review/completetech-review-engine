import { describe, expect, it } from 'vitest';
import { compareModelArrayItemBounds } from '../src/model-array-item-bounds.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (item: Record<string, unknown>, bounds: Record<string, unknown> = {}) => ({
  type: 'array',
  items: item,
  ...bounds,
});
const num = (bounds: Record<string, unknown> = {}) => ({ type: 'number', ...bounds });
const int = (bounds: Record<string, unknown> = {}) => ({ type: 'integer', ...bounds });

describe('ModelGuard numeric array item range comparison', () => {
  it('reports widened inclusive and exclusive item endpoints, including lost bounds', () => {
    const result = compareModelArrayItemBounds(
      schema({
        inclusive: array(num({ minimum: 1, maximum: 9 })),
        exclusive: array(num({ exclusiveMinimum: 0, exclusiveMaximum: 10 })),
        lost: array(int({ minimum: 2, maximum: 8 })),
      }),
      schema({
        inclusive: array(num({ minimum: 0, maximum: 10 })),
        exclusive: array(num({ minimum: 0, maximum: 10 })),
        lost: array(int()),
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'widened-maximum',
        path: ['exclusive', '$item'],
        beforeBound: { value: 10, exclusive: true },
        afterBound: { value: 10, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-minimum',
        path: ['exclusive', '$item'],
        beforeBound: { value: 0, exclusive: true },
        afterBound: { value: 0, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-maximum',
        path: ['inclusive', '$item'],
        beforeBound: { value: 9, exclusive: false },
        afterBound: { value: 10, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-minimum',
        path: ['inclusive', '$item'],
        beforeBound: { value: 1, exclusive: false },
        afterBound: { value: 0, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-maximum',
        path: ['lost', '$item'],
        beforeBound: { value: 8, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-minimum',
        path: ['lost', '$item'],
        beforeBound: { value: 2, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores tightening and unchanged ranges', () => {
    expect(
      compareModelArrayItemBounds(
        schema({ a: array(num({ minimum: 0, maximum: 10 }), { minItems: 1, maxItems: 5 }) }),
        schema({ a: array(num({ minimum: 2, maximum: 8 }), { minItems: 2, maxItems: 4 }) }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports relaxed or lost array length bounds separately from item bounds', () => {
    expect(
      compareModelArrayItemBounds(
        schema({
          a: array(num({ minimum: 0 }), { minItems: 3, maxItems: 8 }),
          b: array(num(), { maxItems: 4 }),
        }),
        schema({
          a: array(num({ minimum: -1 }), { minItems: 1 }),
          b: array(num(), { maxItems: 9 }),
        }),
      ).diagnostics,
    ).toEqual([
      { code: 'widened-max-items', path: ['a'], beforeBound: 8, evidenceLevel: 'model_inferred' },
      {
        code: 'widened-min-items',
        path: ['a'],
        beforeBound: 3,
        afterBound: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-minimum',
        path: ['a', '$item'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: -1, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-max-items',
        path: ['b'],
        beforeBound: 4,
        afterBound: 9,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('matches exact segment paths, including nested and dotted property names', () => {
    const before = schema({
      nested: schema({ values: array(num({ minimum: 1 })) }),
      'nested.values': array(num({ minimum: 1 })),
    });
    const after = schema({
      'nested.values': array(num({ minimum: 0 })),
      nested: schema({ values: array(num({ minimum: 0 })) }),
    });
    expect(
      compareModelArrayItemBounds(before, after).diagnostics.map((d) =>
        'path' in d ? d.path : [],
      ),
    ).toEqual([
      ['nested', 'values', '$item'],
      ['nested.values', '$item'],
    ]);
  });

  it('is deterministic under reordered properties and makes changed item types inconclusive', () => {
    const before = schema({ z: array(num({ minimum: 1 })), a: array(int({ maximum: 9 })) });
    const reordered = schema({ a: array(int({ maximum: 9 })), z: array(num({ minimum: 1 })) });
    const after = schema({ a: array(int({ maximum: 10 })), z: array(num({ minimum: 0 })) });
    expect(compareModelArrayItemBounds(before, after)).toEqual(
      compareModelArrayItemBounds(reordered, after),
    );
    expect(
      compareModelArrayItemBounds(before, schema({ z: array(int()), a: array(int()) })).status,
    ).toBe('inconclusive');
  });

  it('keeps disjoint ranges and unsupported schemas inconclusive', () => {
    const base = schema({ x: array(num()), y: array(num()) });
    const invalid: unknown[] = [
      schema({ x: array(num({ minimum: 4, maximum: 3 })), y: array(num()) }),
      schema({ x: { type: 'array', items: [num()] }, y: array(num()) }),
      schema({ x: array({ $ref: '#/$defs/Value' }), y: array(num()) }),
      schema({ x: array(num({ minimum: 0, multipleOf: 2 })), y: array(num()) }),
    ];
    for (const candidate of invalid)
      expect(compareModelArrayItemBounds(base, candidate).status).toBe('inconclusive');
  });

  it('enforces input size limits', () => {
    const tooWide = schema(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array(num())])),
    );
    expect(() => compareModelArrayItemBounds(schema({ ok: array(num()) }), tooWide)).toThrow(
      'invalid or oversized input',
    );
  });
});
