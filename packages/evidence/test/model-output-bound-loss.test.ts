import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_BOUND_LOSS_VERSION,
  compareModelOutputBoundLoss,
} from '../src/model-output-bound-loss.js';

const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const num = (constraints: Record<string, unknown> = {}) => ({ type: 'number', ...constraints });
const int = (constraints: Record<string, unknown> = {}) => ({ type: 'integer', ...constraints });

describe('ModelGuard output bound loss comparison', () => {
  it('reports removed bounds and ranges that admit newly possible negative values', () => {
    const result = compareModelOutputBoundLoss(
      object({ removed: num({ minimum: 0 }), range: num({ minimum: 0, maximum: 10 }) }),
      object({ removed: num(), range: num({ minimum: -5, maximum: 10 }) }),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'weakened-minimum',
        path: ['range'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: -5, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'weakened-minimum',
        path: ['removed'],
        beforeBound: { value: 0, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result).toMatchObject({ status: 'complete', evidenceLevel: 'model_inferred' });
  });

  it('reports an exclusive endpoint becoming inclusive', () => {
    expect(
      compareModelOutputBoundLoss(
        object({ score: num({ exclusiveMaximum: 1 }) }),
        object({ score: num({ maximum: 1 }) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'weakened-maximum',
        path: ['score'],
        beforeBound: { value: 1, exclusive: true },
        afterBound: { value: 1, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats equivalent fractional integer bounds as the same domain', () => {
    const before = object({ count: int({ minimum: 1.2, maximum: 4.8 }) });
    const after = object({ count: int({ exclusiveMinimum: 1, exclusiveMaximum: 5 }) });
    expect(compareModelOutputBoundLoss(before, after).diagnostics).toEqual([]);
  });

  it('preserves nested segments and dotted property names in paths', () => {
    const before = object({
      nested: object({ value: num({ minimum: 0 }) }),
      'nested.value': num({ minimum: 0 }),
    });
    const after = object({ nested: object({ value: num() }), 'nested.value': num() });
    expect(
      compareModelOutputBoundLoss(before, after).diagnostics.map((item) =>
        'path' in item ? item.path : [],
      ),
    ).toEqual([['nested', 'value'], ['nested.value']]);
  });

  it('returns bounded model_inferred inconclusive output for unsupported references without partial findings', () => {
    const result = compareModelOutputBoundLoss(
      object({ changed: num({ minimum: 0 }), unsupported: num() }),
      object({ changed: num(), unsupported: { $ref: '#/$defs/Number' } }),
    );
    expect(result).toEqual({
      validatorVersion: MODEL_OUTPUT_BOUND_LOSS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
