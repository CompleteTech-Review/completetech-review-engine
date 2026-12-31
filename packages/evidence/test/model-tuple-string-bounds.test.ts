import { describe, expect, it } from 'vitest';
import { MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT } from '../src/model-output-tuple-shape.js';
import { compareModelTupleStringBounds } from '../src/model-tuple-string-bounds.js';

const root = (schema: Record<string, unknown>) => ({
  $schema: MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT,
  ...schema,
});
const tuple = (prefixItems: readonly unknown[], items: boolean, maxItems?: number) => ({
  type: 'array',
  prefixItems,
  items,
  ...(maxItems === undefined ? {} : { maxItems }),
});
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const string = (bounds: Record<string, unknown> = {}) => ({ type: 'string', ...bounds });
const leaf = (type: string) => ({ type });

describe('ModelGuard tuple string bounds', () => {
  it('reports relaxed minima, increased maxima, and removed maxima with exact tuple paths', () => {
    const before = root(
      tuple(
        [
          object({ value: string({ minLength: 4, maxLength: 12 }) }),
          string({ maxLength: 5 }),
          string({ minLength: 3, maxLength: 9 }),
        ],
        false,
      ),
    );
    const after = root(
      tuple(
        [
          object({ value: string({ minLength: 1, maxLength: 20 }) }),
          string({ maxLength: 8 }),
          string({ minLength: 0 }),
        ],
        false,
      ),
    );
    expect(compareModelTupleStringBounds(before, after).diagnostics).toEqual([
      {
        code: 'decreased-min-length',
        path: [
          { kind: 'tuple', index: 0 },
          { kind: 'property', name: 'value' },
        ],
        beforeLimit: 4,
        afterLimit: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'increased-max-length',
        path: [
          { kind: 'tuple', index: 0 },
          { kind: 'property', name: 'value' },
        ],
        beforeLimit: 12,
        afterLimit: 20,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'increased-max-length',
        path: [{ kind: 'tuple', index: 1 }],
        beforeLimit: 5,
        afterLimit: 8,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'decreased-min-length',
        path: [{ kind: 'tuple', index: 2 }],
        beforeLimit: 3,
        afterLimit: 0,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-max-length',
        path: [{ kind: 'tuple', index: 2 }],
        beforeLimit: 9,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps repeated property names distinct by tuple index alongside a simultaneous tightening', () => {
    const before = root(
      tuple(
        [
          object({ value: string({ minLength: 2, maxLength: 10 }) }),
          object({ value: string({ minLength: 0, maxLength: 6 }) }),
        ],
        false,
      ),
    );
    const after = root(
      tuple(
        [
          object({ value: string({ minLength: 1, maxLength: 8 }) }),
          object({ value: string({ minLength: 1, maxLength: 9 }) }),
        ],
        false,
      ),
    );
    expect(compareModelTupleStringBounds(before, after).diagnostics).toEqual([
      {
        code: 'decreased-min-length',
        path: [
          { kind: 'tuple', index: 0 },
          { kind: 'property', name: 'value' },
        ],
        beforeLimit: 2,
        afterLimit: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'increased-max-length',
        path: [
          { kind: 'tuple', index: 1 },
          { kind: 'property', name: 'value' },
        ],
        beforeLimit: 6,
        afterLimit: 9,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accounts for the default minimum of zero and distinguishes a removed maximum', () => {
    const result = compareModelTupleStringBounds(
      root(tuple([string({ minLength: 2 }), string({ maxLength: 4 })], false)),
      root(tuple([string(), string()], false)),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'decreased-min-length',
        path: [{ kind: 'tuple', index: 0 }],
        beforeLimit: 2,
        afterLimit: 0,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-max-length',
        path: [{ kind: 'tuple', index: 1 }],
        beforeLimit: 4,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report positions excluded by maxItems and ignores homogeneous arrays', () => {
    const before = root(tuple([string({ maxLength: 3 }), string({ maxLength: 4 })], false));
    const after = root(tuple([string({ maxLength: 8 }), string({ maxLength: 9 })], false, 1));
    expect(compareModelTupleStringBounds(before, after).diagnostics).toEqual([
      {
        code: 'increased-max-length',
        path: [{ kind: 'tuple', index: 0 }],
        beforeLimit: 3,
        afterLimit: 8,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compareModelTupleStringBounds(
        root({ type: 'array', items: string({ maxLength: 3 }) }),
        root({ type: 'array', items: string({ maxLength: 9 }) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for references, alternatives, malformed bounds, and incomplete inputs', () => {
    const valid = root(tuple([string({ maxLength: 8 })], false));
    const invalid: unknown[] = [
      undefined,
      root(tuple([{ $ref: '#/$defs/value' }], false)),
      root(tuple([{ anyOf: [string(), leaf('null')] }], false)),
      root(tuple([string({ minLength: -1 })], false)),
      root(tuple([string({ minLength: 9, maxLength: 8 })], false)),
      root(tuple([string({ maxLength: Number.MAX_SAFE_INTEGER + 1 })], false)),
      root({ type: 'array', items: string(), maxItems: 1 }),
      root(tuple([string()], false, -1)),
    ];
    for (const candidate of invalid) {
      expect(compareModelTupleStringBounds(valid, candidate).status).toBe('inconclusive');
      expect(compareModelTupleStringBounds(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('is bounded, deterministic, and keeps diagnostics model inferred', () => {
    const before = root(object({ pair: tuple([string({ maxLength: 2 })], false) }));
    const after = root(object({ pair: tuple([string({ maxLength: 5 })], false) }));
    const first = compareModelTupleStringBounds(before, after);
    expect(compareModelTupleStringBounds(structuredClone(before), structuredClone(after))).toEqual(
      first,
    );
    expect(first.evidenceLevel).toBe('model_inferred');
    expect(first.diagnostics.every((item) => item.evidenceLevel === 'model_inferred')).toBe(true);
    let oversized: unknown = string();
    for (let i = 0; i < 14; i++) oversized = tuple([oversized], false);
    expect(
      compareModelTupleStringBounds(root(tuple([string()], false)), root(tuple([oversized], false)))
        .status,
    ).toBe('inconclusive');
  });
});
