import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION,
  compareModelOutputMapRequiredFields,
} from '../src/model-output-map-required-fields.js';

const object = (properties: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...options,
});
const field = (type = 'string') => ({ type });
const value = (required: string[], properties: Record<string, unknown> = { id: field() }) =>
  object(properties, { required });
const map = (required: string[], properties?: Record<string, unknown>) =>
  object({}, { additionalProperties: value(required, properties) });

describe('ModelGuard output dictionary required fields', () => {
  it('reports weakened required fields at retained nested dictionary paths', () => {
    const before = object({
      left: map(['id'], { id: field(), detail: object({ code: field() }, { required: ['code'] }) }),
      right: object({ items: map(['id']) }),
    });
    const after = object({
      left: map([], { id: field(), detail: object({ code: field() }, { required: [] }) }),
      right: object({ items: map([]) }),
    });
    expect(compareModelOutputMapRequiredFields(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'map-value-field-became-optional',
          mapPath: ['left'],
          fieldPath: ['detail', 'code'],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'map-value-field-became-optional',
          mapPath: ['left'],
          fieldPath: ['id'],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'map-value-field-became-optional',
          mapPath: ['right', 'items'],
          fieldPath: ['id'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('is insensitive to reordered required lists and reports no newly required fields', () => {
    const before = object({ values: map(['id', 'name'], { id: field(), name: field() }) });
    const reordered = object({ values: map(['name', 'id'], { name: field(), id: field() }) });
    const newlyRequired = object({ values: map(['id', 'name'], { id: field(), name: field() }) });
    expect(compareModelOutputMapRequiredFields(before, reordered)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compareModelOutputMapRequiredFields(
        object({ values: map(['id'], { id: field(), name: field() }) }),
        newlyRequired,
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('does not treat closed objects as dictionaries with possible entries', () => {
    const before = object({
      values: object({ id: field() }, { required: ['id'], additionalProperties: false }),
    });
    const after = object({
      values: object({ id: field() }, { required: [], additionalProperties: false }),
    });
    expect(compareModelOutputMapRequiredFields(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores primitive map values while comparing object-valued maps', () => {
    const before = object({
      primitive: object({}, { additionalProperties: field() }),
      records: map(['id']),
    });
    const after = object({
      primitive: object({}, { additionalProperties: { type: 'number' } }),
      records: map([]),
    });
    expect(compareModelOutputMapRequiredFields(before, after).diagnostics).toEqual([
      {
        code: 'map-value-field-became-optional',
        mapPath: ['records'],
        fieldPath: ['id'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it.each([
    ['$ref', object({}, { additionalProperties: { $ref: '#/$defs/Value' } })],
    ['composition', { type: 'object', properties: {}, anyOf: [] }],
    [
      'unsupported nested value',
      object({}, { additionalProperties: { type: 'object', properties: {}, oneOf: [] } }),
    ],
  ])('marks unsupported %s incomplete without partial results', (_label, candidate) => {
    const valid = object({ values: map(['id']) });
    expect(compareModelOutputMapRequiredFields(valid, candidate)).toEqual({
      validatorVersion: MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
