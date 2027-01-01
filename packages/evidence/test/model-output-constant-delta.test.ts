import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_CONSTANT_DELTA_VERSION,
  compareModelOutputConstantDelta,
} from '../src/model-output-constant-delta.js';

const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const leaf = (type: string, constant?: unknown) =>
  constant === undefined ? { type } : { type, const: constant };

describe('ModelGuard output constant delta', () => {
  it('reports newly fixed scalar values and changed constants without returning literal values', () => {
    const result = compareModelOutputConstantDelta(
      object({ fresh: leaf('string'), changed: leaf('string', 'amber_953') }),
      object({ fresh: leaf('string', 'violet_742'), changed: leaf('string', 'cobalt_186') }),
    );

    expect(result).toEqual({
      validatorVersion: MODEL_OUTPUT_CONSTANT_DELTA_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        { code: 'changed-constant', path: ['changed'], evidenceLevel: 'model_inferred' },
        { code: 'newly-fixed-value', path: ['fresh'], evidenceLevel: 'model_inferred' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('violet_742');
    expect(JSON.stringify(result)).not.toContain('amber_953');
    expect(JSON.stringify(result)).not.toContain('cobalt_186');
  });

  it('distinguishes omitted const from null, false, zero, and empty string', () => {
    const before = object({
      nil: leaf('null'),
      flag: leaf('boolean'),
      count: leaf('number'),
      text: leaf('string'),
    });
    const after = object({
      nil: { type: 'null', const: null },
      flag: { type: 'boolean', const: false },
      count: { type: 'number', const: 0 },
      text: { type: 'string', const: '' },
    });
    expect(compareModelOutputConstantDelta(before, after).diagnostics).toEqual([
      { code: 'newly-fixed-value', path: ['count'], evidenceLevel: 'model_inferred' },
      { code: 'newly-fixed-value', path: ['flag'], evidenceLevel: 'model_inferred' },
      { code: 'newly-fixed-value', path: ['nil'], evidenceLevel: 'model_inferred' },
      { code: 'newly-fixed-value', path: ['text'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('reports dropped constants as relaxation and ignores unchanged or non-retained properties', () => {
    const result = compareModelOutputConstantDelta(
      object({
        kept: leaf('boolean', false),
        dropped: leaf('number', 0),
        unchanged: leaf('null', null),
      }),
      object({ kept: leaf('boolean'), unchanged: leaf('null', null), added: leaf('string', '') }),
    );
    expect(result.diagnostics).toEqual([
      { code: 'relaxed-constant', path: ['kept'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('uses strict scalar equality, including false versus zero, and reports only actual changes', () => {
    const result = compareModelOutputConstantDelta(
      object({ value: leaf('number', 0), stable: leaf('boolean', false) }),
      object({ value: leaf('number', 1), stable: leaf('boolean', false) }),
    );
    expect(result.diagnostics).toEqual([
      { code: 'changed-constant', path: ['value'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('compares nested properties by exact names and sorts paths deterministically', () => {
    const before = object({ z: object({ value: leaf('string', 'a') }), 'z.value': leaf('number') });
    const after = object({
      'z.value': leaf('number', 0),
      z: object({ value: leaf('string', 'b') }),
    });
    const expected = [
      { code: 'changed-constant', path: ['z', 'value'], evidenceLevel: 'model_inferred' },
      { code: 'newly-fixed-value', path: ['z.value'], evidenceLevel: 'model_inferred' },
    ];
    expect(compareModelOutputConstantDelta(before, after).diagnostics).toEqual([
      { code: 'changed-constant', path: ['z', 'value'], evidenceLevel: 'model_inferred' },
      { code: 'newly-fixed-value', path: ['z.value'], evidenceLevel: 'model_inferred' },
    ]);
    expect(
      compareModelOutputConstantDelta(
        object({ 'z.value': leaf('number'), z: object({ value: leaf('string', 'a') }) }),
        after,
      ).diagnostics,
    ).toEqual(expected);
  });

  it('returns inconclusive without partial findings for unsupported objects, type conflicts, references, and malformed schemas', () => {
    const valid = object({ changed: leaf('string', 'before'), stable: leaf('boolean', false) });
    const invalid: unknown[] = [
      object({ bad: { type: 'object', const: { nested: true }, properties: {} } }),
      object({ bad: { type: 'array', const: [] } }),
      object({ bad: { type: 'string', const: 0 } }),
      object({ bad: { type: 'integer', const: 1.5 } }),
      object({ bad: { type: ['string', 'null'], const: 'x' } }),
      object({ bad: { type: 'number', const: false } }),
      object({ bad: { $ref: '#/$defs/value' } }),
      { $ref: '#/$defs/output' },
      object({ bad: { type: 'string', const: 'x', enum: ['x'] } }),
      object({ changed: leaf('number', 2), stable: leaf('boolean', false) }),
    ];
    for (const candidate of invalid) {
      expect(compareModelOutputConstantDelta(valid, candidate)).toEqual({
        validatorVersion: MODEL_OUTPUT_CONSTANT_DELTA_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
