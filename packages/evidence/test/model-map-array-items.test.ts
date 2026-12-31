import { describe, expect, it } from 'vitest';
import { compareModelMapArrayItems } from '../src/model-map-array-items.js';

const object = (properties: Record<string, unknown>, additionalProperties?: unknown) => ({
  type: 'object',
  properties,
  ...(additionalProperties === undefined ? {} : { additionalProperties }),
});
const dictionary = (items: unknown, properties: Record<string, unknown> = {}) =>
  object(properties, { type: 'array', items });
const array = (items: unknown) => ({ type: 'array', items });
const str = (constraints: Record<string, unknown> = {}) => ({ type: 'string', ...constraints });
const num = (constraints: Record<string, unknown> = {}) => ({ type: 'number', ...constraints });

describe('ModelGuard dictionary array item comparison', () => {
  it('reports item constraint loss, newly nullable items, and primitive type changes', () => {
    const result = compareModelMapArrayItems(
      object(
        {},
        {
          type: 'array',
          items: str({ minLength: 2, maxLength: 20 }),
        },
      ),
      object(
        {},
        {
          type: 'array',
          items: { type: ['string', 'null'], maxLength: 20 },
        },
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'lost-item-constraint',
        path: ['$additionalProperties', '$item'],
        keyword: 'minLength',
        beforeValue: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-nullable-items',
        path: ['$additionalProperties', '$item'],
        beforeType: 'string',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compareModelMapArrayItems(
        object({}, { type: 'array', items: num({ minimum: 1 }) }),
        object({}, { type: 'array', items: str() }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'changed-item-type',
        path: ['$additionalProperties', '$item'],
        beforeType: 'number',
        afterType: 'string',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps exact dictionary paths separate from declared siblings and nested dictionaries', () => {
    const before = object(
      {
        'a.b': object(
          { fixed: array(str({ minLength: 3 })) },
          { type: 'array', items: str({ minLength: 4 }) },
        ),
        a: object({}, { type: 'array', items: num({ minimum: 0 }) }),
        other: array(str({ minLength: 1 })),
      },
      { type: 'array', items: str({ minLength: 5 }) },
    );
    const after = object(
      {
        a: object({}, { type: 'array', items: num() }),
        other: array(str()),
        'a.b': object({ fixed: array(str()) }, { type: 'array', items: str() }),
      },
      { type: 'array', items: str() },
    );
    expect(compareModelMapArrayItems(before, after).diagnostics).toMatchObject([
      { code: 'lost-item-constraint', path: ['$additionalProperties', '$item'] },
      { code: 'lost-item-constraint', path: ['a', '$additionalProperties', '$item'] },
      { code: 'lost-item-constraint', path: ['a.b', '$additionalProperties', '$item'] },
    ]);
    expect(compareModelMapArrayItems(before, after).diagnostics).toHaveLength(3);
  });

  it('handles unchanged arrays, empty property inventories, multiple dictionaries, and reordered schemas', () => {
    const before = object(
      {
        first: dictionary(str({ minLength: 2 }), { z: str(), a: num() }),
        second: dictionary(num()),
      },
      { type: 'array', items: str() },
    );
    const after = object(
      {
        second: dictionary(num()),
        first: dictionary(str({ minLength: 2 }), { a: num(), z: str() }),
      },
      { type: 'array', items: str() },
    );
    expect(compareModelMapArrayItems(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compareModelMapArrayItems(
        object({}, { type: 'array', items: str() }),
        object({}, { type: 'array', items: str({ minLength: 1 }) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores added and removed dictionaries but rejects unresolved or complex retained inputs', () => {
    const baseline = object({ retained: dictionary(str()) });
    expect(
      compareModelMapArrayItems(
        baseline,
        object({ retained: dictionary(str()), added: dictionary(num()) }),
      ),
    ).toMatchObject({ status: 'complete' });
    for (const candidate of [
      object({ retained: dictionary({ $ref: '#/$defs/Item' }) }),
      object({ retained: dictionary({ anyOf: [str(), num()] }) }),
      object({ retained: dictionary([str(), num()]) }),
      object({ retained: { $ref: '#/$defs/Dictionary' } }),
      object({ retained: dictionary({ type: ['string', 'number'] }) }),
    ])
      expect(compareModelMapArrayItems(baseline, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
  });

  it('uses ModelGuard depth and input bounds', () => {
    const nested = (depth: number): unknown =>
      depth === 0 ? dictionary(str()) : object({ child: nested(depth - 1) });
    expect(compareModelMapArrayItems(nested(4), nested(4))).toMatchObject({ status: 'complete' });
    expect(() => compareModelMapArrayItems(nested(12), nested(12))).toThrow(
      'invalid or oversized input',
    );
    const wide = object(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, str()])),
    );
    expect(() => compareModelMapArrayItems(wide, wide)).toThrow('invalid or oversized input');
  });
});
