import { describe, expect, it } from 'vitest';
import {
  MODEL_OBJECT_PROPERTY_COUNTS_VERSION,
  compareModelObjectPropertyCounts,
} from '../src/model-object-property-counts.js';

const object = (
  properties: Record<string, unknown>,
  constraints: Record<string, unknown> = {},
) => ({
  type: 'object',
  properties,
  ...constraints,
});
const leaf = { type: 'string' };
const inconclusive = {
  validatorVersion: MODEL_OBJECT_PROPERTY_COUNTS_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard object property count comparison', () => {
  it('reports newly finite root and retained child maxima and tightened minima', () => {
    const before = object({ child: object({ value: leaf }) });
    const after = object(
      { child: object({ value: leaf }, { minProperties: 2, maxProperties: 4 }) },
      { minProperties: 1, maxProperties: 8 },
    );
    expect(compareModelObjectPropertyCounts(before, after).diagnostics).toEqual([
      { code: 'tightened-maximum', path: [], afterValue: 8, evidenceLevel: 'model_inferred' },
      {
        code: 'tightened-minimum',
        path: [],
        beforeValue: 0,
        afterValue: 1,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-maximum',
        path: ['child'],
        afterValue: 4,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['child'],
        beforeValue: 0,
        afterValue: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats explicit zero as a finite minimum and reports a newly finite zero maximum', () => {
    const result = compareModelObjectPropertyCounts(
      object({ child: object({}) }),
      object({ child: object({}, { minProperties: 0, maxProperties: 0 }) }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'tightened-maximum',
        path: ['child'],
        afterValue: 0,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores relaxed, removed, unchanged, and added object constraints', () => {
    const before = object({
      kept: object({}, { minProperties: 3, maxProperties: 5 }),
      gone: object({}),
    });
    const after = object({
      kept: object({}, { minProperties: 1, maxProperties: 9 }),
      added: object({}, { maxProperties: 0 }),
    });
    expect(compareModelObjectPropertyCounts(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps independent same-named children under distinct paths', () => {
    const before = object({
      left: object({ item: object({}) }),
      right: object({ item: object({}) }),
    });
    const after = object({
      right: object({ item: object({}, { maxProperties: 2 }) }),
      left: object({ item: object({}, { maxProperties: 1 }) }),
    });
    expect(compareModelObjectPropertyCounts(before, after).diagnostics).toMatchObject([
      { code: 'tightened-maximum', path: ['left', 'item'], afterValue: 1 },
      { code: 'tightened-maximum', path: ['right', 'item'], afterValue: 2 },
    ]);
  });

  it('is identical for reordered inputs and sorts diagnostics deterministically', () => {
    const before = object({ z: object({}), a: object({}) });
    const after = object({
      z: object({}, { minProperties: 2 }),
      a: object({}, { maxProperties: 3 }),
    });
    const reordered = object({ a: object({}), z: object({}) });
    expect(compareModelObjectPropertyCounts(before, after)).toEqual(
      compareModelObjectPropertyCounts(reordered, after),
    );
    expect(compareModelObjectPropertyCounts(before, after).diagnostics).toMatchObject([
      { path: ['a'] },
      { path: ['z'] },
    ]);
  });

  it('returns inconclusive for contradictory, unsafe, unsupported, and referenced schemas', () => {
    const base = object({ child: object({}) });
    const invalid = [
      object({ child: object({}, { minProperties: 3, maxProperties: 2 }) }),
      object({ child: object({}, { minProperties: Number.MAX_SAFE_INTEGER + 1 }) }),
      object({ child: object({}, { maxProperties: 1.5 }) }),
      object({ child: object({}, { minProperties: -1 }) }),
      object({ child: object({}, { patternProperties: {} }) }),
      object({ child: { $ref: '#/$defs/Child' } }),
      object({ child: { anyOf: [object({})] } }),
      { $ref: '#/$defs/Output' },
    ];
    for (const [index, candidate] of invalid.entries()) {
      expect(compareModelObjectPropertyCounts(base, candidate), `forward case ${index}`).toEqual(
        inconclusive,
      );
      expect(compareModelObjectPropertyCounts(candidate, base)).toEqual(inconclusive);
    }
  });
});
