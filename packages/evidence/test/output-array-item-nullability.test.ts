import { describe, expect, it } from 'vitest';
import {
  compareOutputArrayItemNullability,
  OUTPUT_ARRAY_ITEM_NULLABILITY_DIALECT,
} from '../src/output-array-item-nullability.js';

const schema = (properties: Record<string, unknown>) => ({
  $schema: OUTPUT_ARRAY_ITEM_NULLABILITY_DIALECT,
  type: 'object',
  properties,
});
const array = (items: unknown, type: unknown = 'array') => ({ type, items });
const item = (type: unknown) => ({ type });
const path = (name: string) => [{ kind: 'property', name }];

describe('ModelGuard output array item nullability', () => {
  it('reports relaxed and tightened primitive item nullability at exact paths', () => {
    expect(
      compareOutputArrayItemNullability(
        schema({
          nested: {
            type: 'object',
            properties: { maybe: array(item('string')), strict: array(item(['null', 'integer'])) },
          },
        }),
        schema({
          nested: {
            type: 'object',
            properties: { maybe: array(item(['string', 'null'])), strict: array(item('integer')) },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'array-items-became-nullable',
          path: path('nested').concat({ kind: 'property', name: 'maybe' }),
          itemType: 'string',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'array-items-became-non-nullable',
          path: path('nested').concat({ kind: 'property', name: 'strict' }),
          itemType: 'integer',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('normalizes item union order, isolates similar sibling names, and ignores container nullability', () => {
    const before = schema({
      values: array(item('number')),
      valuesExtra: array(item(['null', 'number'])),
      container: array(item('boolean')),
    });
    const after = schema({
      container: array(item('boolean'), ['null', 'array']),
      valuesExtra: array(item(['number', 'null'])),
      values: array(item(['number', 'null']), ['array', 'null']),
    });
    expect(compareOutputArrayItemNullability(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'array-items-became-nullable',
          path: path('values'),
          itemType: 'number',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps result stable when object properties are reordered', () => {
    const before = schema({ z: array(item('string')), a: array(item('boolean')) });
    const after = schema({
      a: array(item(['boolean', 'null'])),
      z: array(item(['string', 'null'])),
    });
    expect(compareOutputArrayItemNullability(before, after)).toEqual(
      compareOutputArrayItemNullability(structuredClone(before), structuredClone(after)),
    );
    expect(
      compareOutputArrayItemNullability(before, after).diagnostics.map((d) =>
        'path' in d ? d.path.map((segment) => segment.name).join('.') : d.code,
      ),
    ).toEqual(['a', 'z']);
  });

  it('returns one inconclusive diagnostic for partial or unsupported schemas', () => {
    const valid = schema({ values: array(item('string')) });
    const unsupported = [
      { type: 'object', properties: { values: array(item('string')) } },
      schema({ values: { type: 'array', prefixItems: [item('string')] } }),
      schema({ values: array(item({ anyOf: [item('string'), item('null')] })) }),
      schema({ values: array(item(['string', 'number', 'null'])) }),
      schema({ values: array(item('string')), other: { $ref: '#/$defs/Other' } }),
      { ...valid, $schema: 'https://json-schema.org/draft/2019-09/schema' },
    ];
    for (const candidate of unsupported) {
      expect(compareOutputArrayItemNullability(valid, candidate)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('rejects a changed primitive item type rather than attributing it to nullability', () => {
    expect(
      compareOutputArrayItemNullability(
        schema({ values: array(item('string')) }),
        schema({ values: array(item(['number', 'null'])) }),
      ).status,
    ).toBe('inconclusive');
  });

  it('bounds decoded input and rejects cycles', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(compareOutputArrayItemNullability(cycle, schema({})).status).toBe('inconclusive');
    const tooWide = schema(
      Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`p${i}`, array(item('string'))])),
    );
    expect(compareOutputArrayItemNullability(tooWide, schema({})).status).toBe('inconclusive');
  });
});
