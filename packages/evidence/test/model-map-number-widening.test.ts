import { describe, expect, it } from 'vitest';
import { compareModelMapNumberWidening } from '../src/model-map-number-widening.js';

const object = (properties: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...options,
});
const map = (type: string, bounds: Record<string, unknown> = {}, properties = {}) =>
  object(properties, { additionalProperties: { type, ...bounds } });

describe('ModelGuard numeric dictionary value widening', () => {
  it('reports loosened inclusive and exclusive bounds with the newly possible interval', () => {
    const result = compareModelMapNumberWidening(
      object({ values: map('number', { minimum: 2, maximum: 8 }) }),
      object({ values: map('number', { exclusiveMinimum: 1, exclusiveMaximum: 9 }) }),
    );
    expect(result).toMatchObject({ status: 'complete', evidenceLevel: 'model_inferred' });
    expect(result.diagnostics).toEqual([
      {
        code: 'widened-maximum',
        path: ['values'],
        beforeBound: { value: 8, exclusive: false },
        afterBound: { value: 9, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-minimum',
        path: ['values'],
        beforeBound: { value: 2, exclusive: false },
        afterBound: { value: 1, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('recognizes equivalent integer endpoints and reports removed bounds', () => {
    const same = compareModelMapNumberWidening(
      object({ values: map('integer', { minimum: 2, maximum: 8 }) }),
      object({ values: map('integer', { exclusiveMinimum: 1, exclusiveMaximum: 9 }) }),
    );
    expect(same.diagnostics).toEqual([]);
    const removed = compareModelMapNumberWidening(
      object({ values: map('integer', { minimum: 2 }) }),
      object({ values: map('integer') }),
    );
    expect(removed.diagnostics).toEqual([
      {
        code: 'widened-minimum',
        path: ['values'],
        beforeBound: { value: 2, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
    const unconstrained = compareModelMapNumberWidening(
      object({ values: map('number', { maximum: 8 }) }),
      object({ values: object({}) }),
    );
    expect(unconstrained.diagnostics).toMatchObject([
      { code: 'widened-maximum', path: ['values'], beforeBound: { value: 8 } },
    ]);
  });

  it('ignores tightening and unchanged bounds', () => {
    const before = object({ a: map('number', { minimum: 2 }), b: map('number', { maximum: 8 }) });
    const after = object({ a: map('number', { minimum: 3 }), b: map('number', { maximum: 8 }) });
    expect(compareModelMapNumberWidening(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps dotted keys as path segments and compares nested dictionaries', () => {
    const result = compareModelMapNumberWidening(
      object({
        'metrics.latency': map('number', { minimum: 5 }),
        nested: map('integer', {}, { inner: map('number', { maximum: 4 }) }),
      }),
      object({
        'metrics.latency': map('number'),
        nested: map('integer', {}, { inner: map('number') }),
      }),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'widened-minimum', path: ['metrics.latency'] },
      { code: 'widened-maximum', path: ['nested', 'inner'] },
    ]);
  });

  it('does not compare bounds across dictionary value type changes', () => {
    const result = compareModelMapNumberWidening(
      object({ values: map('integer', { minimum: 4 }) }),
      object({ values: map('number') }),
    );
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('returns inconclusive for contradictory, unsupported, or unsafe integer bounds', () => {
    const before = object({ values: map('integer', { minimum: 2 }) });
    for (const after of [
      object({ values: map('number', { minimum: 3, maximum: 2 }) }),
      object({ values: object({}, { additionalProperties: { type: 'number', multipleOf: 2 } }) }),
      object({ values: map('integer', { minimum: Number.MAX_SAFE_INTEGER + 1 }) }),
    ]) {
      expect(compareModelMapNumberWidening(before, after)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
});
