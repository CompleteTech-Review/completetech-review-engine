import { describe, expect, it } from 'vitest';
import { compareModelMapValueLength } from '../src/model-map-value-length.js';

const object = (properties: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...options,
});
const stringMap = (
  limits: Record<string, unknown> = {},
  properties: Record<string, unknown> = {},
) => object(properties, { additionalProperties: { type: 'string', ...limits } });
const field = (type: string, limits: Record<string, unknown> = {}) => ({ type, ...limits });

describe('ModelGuard dictionary string value lengths', () => {
  it('reports tighter lower and upper limits in retained and nested maps', () => {
    const before = object({
      values: stringMap({ maxLength: 20 }, { child: stringMap() }),
    });
    const after = object({
      values: stringMap({ minLength: 2, maxLength: 12 }, { child: stringMap({ maxLength: 8 }) }),
    });
    expect(compareModelMapValueLength(before, after)).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'increased-map-value-min-length', path: ['values'], beforeLimit: 0, afterLimit: 2 },
        {
          code: 'decreased-map-value-max-length',
          path: ['values'],
          beforeLimit: 20,
          afterLimit: 12,
        },
        {
          code: 'decreased-map-value-max-length',
          path: ['values', 'child'],
          beforeLimit: null,
          afterLimit: 8,
        },
      ],
    });
  });

  it('treats omitted minimum as zero and reports only tightened limits', () => {
    const before = object({ values: stringMap({ minLength: 0, maxLength: 4 }) });
    const after = object({ values: stringMap({ maxLength: 4 }) });
    expect(compareModelMapValueLength(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compareModelMapValueLength(before, object({ values: stringMap({ minLength: 1 }) })),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'increased-map-value-min-length', path: ['values'], beforeLimit: 0, afterLimit: 1 },
      ],
    });
    expect(
      compareModelMapValueLength(
        object({ values: stringMap() }),
        object({ values: stringMap({ maxLength: 0 }) }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'decreased-map-value-max-length',
          path: ['values'],
          beforeLimit: null,
          afterLimit: 0,
        },
      ],
    });
  });

  it('does not compare named sibling properties and preserves colliding path segments', () => {
    const before = object({
      'a/b': stringMap({}, { value: field('string', { maxLength: 30 }) }),
      a: object({ b: stringMap({ maxLength: 30 }) }),
    });
    const after = object({
      'a/b': stringMap({}, { value: field('string', { maxLength: 1 }) }),
      a: object({ b: stringMap({ maxLength: 10 }) }),
    });
    expect(compareModelMapValueLength(before, after).diagnostics).toEqual([
      {
        code: 'decreased-map-value-max-length',
        path: ['a', 'b'],
        beforeLimit: 30,
        afterLimit: 10,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores removed maxima and relaxed limits', () => {
    expect(
      compareModelMapValueLength(
        object({ values: stringMap({ minLength: 3, maxLength: 5 }) }),
        object({ values: stringMap({ minLength: 1 }) }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('returns inconclusive for key-selection patterns, invalid bounds, and unsupported compositions', () => {
    const valid = object({ values: stringMap() });
    for (const candidate of [
      object({ values: stringMap() }, { patternProperties: { '^x': field('string') } }),
      object({ values: stringMap({ minLength: 4, maxLength: 3 }) }),
      object({ values: stringMap({ minLength: -1 }) }),
      object({ values: stringMap({ maxLength: 1.5 }) }),
      object({ values: stringMap({ anyOf: [field('string')] }) }),
    ]) {
      expect(compareModelMapValueLength(valid, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
