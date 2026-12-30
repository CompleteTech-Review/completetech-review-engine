import { describe, expect, it } from 'vitest';
import { compareModelOutputMapValues } from '../src/model-output-map-values.js';

const object = (properties: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...options,
});
const map = (type: string, properties: Record<string, unknown> = {}) =>
  object(properties, { additionalProperties: { type } });
const field = (type: string) => ({ type });

describe('ModelGuard output dictionary value contracts', () => {
  it('reports changed inline primitive value types for required and optional containers', () => {
    const before = object(
      { requiredMap: map('string'), optionalMap: map('integer') },
      { required: ['requiredMap'] },
    );
    const after = object(
      { requiredMap: map('number'), optionalMap: map('boolean') },
      { required: [] },
    );
    expect(compareModelOutputMapValues(before, after).diagnostics).toEqual([
      {
        code: 'changed-map-value-type',
        path: ['optionalMap'],
        beforeType: 'integer',
        afterType: 'boolean',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-map-value-type',
        path: ['requiredMap'],
        beforeType: 'string',
        afterType: 'number',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports typed maps becoming unconstrained and preserves escaped path segments', () => {
    const before = object({ 'a/b~c': map('string', { declared: field('boolean') }) });
    const after = object({ 'a/b~c': object({ declared: field('boolean') }) });
    expect(compareModelOutputMapValues(before, after).diagnostics).toEqual([
      {
        code: 'map-became-unconstrained',
        path: ['a/b~c'],
        beforeType: 'string',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('compares nested dictionaries without treating declared properties as map values', () => {
    const before = object({
      parent: map('string', { field: field('boolean'), nested: map('integer') }),
    });
    const after = object({
      parent: map('number', { field: field('string'), nested: map('string') }),
    });
    expect(compareModelOutputMapValues(before, after).diagnostics).toMatchObject([
      { code: 'changed-map-value-type', path: ['parent'] },
      { code: 'changed-map-value-type', path: ['parent', 'nested'] },
    ]);
    expect(compareModelOutputMapValues(before, after).diagnostics).toHaveLength(2);
  });

  it('ignores reordered properties and a conversion to a closed object', () => {
    const before = object({ first: map('string'), second: field('boolean') });
    const reordered = object({ second: field('boolean'), first: map('string') });
    const closed = object({
      first: object({}, { additionalProperties: false }),
      second: field('boolean'),
    });
    expect(compareModelOutputMapValues(before, reordered)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(compareModelOutputMapValues(before, closed)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for pattern properties, references, and non-inline map schemas', () => {
    const valid = object({ values: map('string') });
    for (const candidate of [
      object({
        values: { type: 'object', properties: {}, patternProperties: { '^x': field('string') } },
      }),
      object({ values: { $ref: '#/$defs/Map' } }),
      object({}, { additionalProperties: { $ref: '#/$defs/Value' } }),
      object({}, { additionalProperties: true }),
    ]) {
      expect(compareModelOutputMapValues(valid, candidate)).toMatchObject({
        status: 'inconclusive',
      });
    }
  });
});
