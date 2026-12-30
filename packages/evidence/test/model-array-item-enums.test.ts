import { describe, expect, it } from 'vitest';
import { compareModelArrayItemEnums } from '../src/model-array-item-enums.js';

const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const array = (type: string, options?: readonly unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'array',
  items: { type, ...(options === undefined ? {} : { enum: options }) },
  ...extra,
});

describe('ModelGuard array item enum delta', () => {
  it('reports unrestricted items becoming enumerated without exposing raw values', () => {
    expect(
      compareModelArrayItemEnums(
        schema({ tags: array('string') }),
        schema({ tags: array('string', ['red', 'blue']) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'items-became-enumerated',
        path: ['tags'],
        afterCount: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('counts distinct removed options and treats reordering as unchanged', () => {
    const before = schema({ status: array('string', ['open', 'closed', 'open']) });
    expect(
      compareModelArrayItemEnums(before, schema({ status: array('string', ['closed', 'open']) }))
        .diagnostics,
    ).toEqual([]);
    expect(
      compareModelArrayItemEnums(before, schema({ status: array('string', ['closed']) }))
        .diagnostics,
    ).toEqual([
      {
        code: 'enum-options-removed',
        path: ['status'],
        beforeCount: 2,
        afterCount: 1,
        removedCount: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('counts total replacement and matches values with type awareness', () => {
    expect(
      compareModelArrayItemEnums(
        schema({ numeric: array('number', [1, 2]), text: array('string', ['1', '2']) }),
        schema({ numeric: array('number', [3, 4]), text: array('string', ['1', '3']) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'enum-options-removed',
        path: ['numeric'],
        beforeCount: 2,
        afterCount: 2,
        removedCount: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'enum-options-removed',
        path: ['text'],
        beforeCount: 2,
        afterCount: 2,
        removedCount: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores widening, changed item types, and array length changes alone', () => {
    expect(
      compareModelArrayItemEnums(
        schema({ narrow: array('string', ['a']), widened: array('string', ['a']), length: array('string') }),
        schema({
          narrow: array('string', ['a', 'b']),
          widened: array('string'),
          length: array('string', undefined, { minItems: 4, maxItems: 5 }),
        }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compareModelArrayItemEnums(schema({ value: array('string', ['a']) }), schema({ value: array('number', [1]) })).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for tuples, invalid enums, and unsupported schema shapes', () => {
    const valid = schema({ values: array('string', ['a']) });
    const invalid = [
      schema({ values: { type: 'array', items: [{ type: 'string' }] } }),
      schema({ values: array('string', [1]) }),
      schema({ values: array('integer', [1.5]) }),
      schema({ values: { ...array('string'), uniqueItems: true } }),
      { ...valid, allOf: [valid] },
    ];
    for (const candidate of invalid) {
      expect(compareModelArrayItemEnums(valid, candidate).status).toBe('inconclusive');
      expect(compareModelArrayItemEnums(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('keeps deterministic property order and preserves uncertainty for incomplete input', () => {
    const before = schema({ z: array('string'), a: array('string', ['x', 'y']) });
    const after = schema({ z: array('string', ['q']), a: array('string', ['x']) });
    const result = compareModelArrayItemEnums(before, after);
    expect(result.diagnostics.map((item) => 'path' in item && item.path[0])).toEqual(['a', 'z']);
    expect(compareModelArrayItemEnums(structuredClone(before), structuredClone(after))).toEqual(
      result,
    );
  });
});
