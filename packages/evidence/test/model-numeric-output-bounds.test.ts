import { describe, expect, it } from 'vitest';
import {
  MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
  compareModelNumericOutputBounds,
} from '../src/model-numeric-output-bounds.js';

const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };

const num = (constraints: Record<string, unknown> = {}) => ({
  type: 'number',
  ...constraints,
});

const int = (constraints: Record<string, unknown> = {}) => ({
  type: 'integer',
  ...constraints,
});

const leaf = (type: string) => ({ type });

describe('ModelGuard numeric output bounds comparison', () => {
  it('reports newly bounded minimum and maximum values on integer and number properties', () => {
    const before = object(
      {
        score: num(),
        retries: int(),
        label: leaf('string'),
      },
      ['score', 'retries'],
    );
    const after = object(
      {
        score: num({ minimum: 0, maximum: 1 }),
        retries: int({ exclusiveMinimum: 0, exclusiveMaximum: 5 }),
        label: leaf('string'),
      },
      ['score', 'retries'],
    );

    expect(compareModelNumericOutputBounds(before, after)).toEqual({
      validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'tightened-maximum',
          path: ['retries'],
          afterBound: { value: 5, exclusive: true },
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-minimum',
          path: ['retries'],
          afterBound: { value: 0, exclusive: true },
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-maximum',
          path: ['score'],
          afterBound: { value: 1, exclusive: false },
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-minimum',
          path: ['score'],
          afterBound: { value: 0, exclusive: false },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports tightened minimum and maximum values including equal endpoints with changed inclusivity', () => {
    const before = object({
      probability: num({ minimum: 0, maximum: 1 }),
      temperature: num({ minimum: -10, maximum: 10 }),
      count: int({ exclusiveMinimum: 0, exclusiveMaximum: 100 }),
    });
    const after = object({
      probability: num({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
      temperature: num({ minimum: -5, maximum: 5 }),
      count: int({ minimum: 2, maximum: 90 }),
    });

    expect(compareModelNumericOutputBounds(before, after).diagnostics).toEqual([
      {
        code: 'tightened-maximum',
        path: ['count'],
        beforeBound: { value: 100, exclusive: true },
        afterBound: { value: 90, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['count'],
        beforeBound: { value: 0, exclusive: true },
        afterBound: { value: 2, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-maximum',
        path: ['probability'],
        beforeBound: { value: 1, exclusive: false },
        afterBound: { value: 1, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['probability'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: 0, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-maximum',
        path: ['temperature'],
        beforeBound: { value: 10, exclusive: false },
        afterBound: { value: 5, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['temperature'],
        beforeBound: { value: -10, exclusive: false },
        afterBound: { value: -5, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores relaxed limits, removed bounds, unchanged bounds, and negative zero equivalence', () => {
    const before = object({
      a: num({ exclusiveMinimum: 0, exclusiveMaximum: 10 }),
      b: int({ minimum: -2, maximum: 8 }),
      c: num({ minimum: 0, maximum: 1 }),
      d: num({ minimum: -0, maximum: 0 }),
    });
    const after = object({
      a: num({ minimum: 0, maximum: 10 }),
      b: int({ minimum: -5, maximum: 12 }),
      c: num(),
      d: num({ minimum: 0, maximum: -0 }),
    });

    expect(compareModelNumericOutputBounds(before, after)).toEqual({
      validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('normalizes combined inclusive and exclusive bounds on the same property', () => {
    const before = object({
      x: num({ minimum: 0, exclusiveMinimum: 0, maximum: 10, exclusiveMaximum: 8 }),
      y: num({ minimum: -5, exclusiveMinimum: -10, maximum: 5, exclusiveMaximum: 10 }),
    });
    const after = object({
      x: num({ exclusiveMinimum: 0, exclusiveMaximum: 8 }),
      y: num({ exclusiveMinimum: -5, exclusiveMaximum: 5 }),
    });

    expect(compareModelNumericOutputBounds(before, after).diagnostics).toEqual([
      {
        code: 'tightened-maximum',
        path: ['y'],
        beforeBound: { value: 5, exclusive: false },
        afterBound: { value: 5, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['y'],
        beforeBound: { value: -5, exclusive: false },
        afterBound: { value: -5, exclusive: true },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves nested paths as segments and keeps dotted property names distinct', () => {
    const before = object({
      metrics: object({
        latency: num({ minimum: 0 }),
      }),
      'metrics.latency': num({ minimum: 0 }),
    });
    const after = object({
      metrics: object({
        latency: num({ minimum: 10 }),
      }),
      'metrics.latency': num({ minimum: 25 }),
    });

    expect(compareModelNumericOutputBounds(before, after).diagnostics).toEqual([
      {
        code: 'tightened-minimum',
        path: ['metrics', 'latency'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: 10, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'tightened-minimum',
        path: ['metrics.latency'],
        beforeBound: { value: 0, exclusive: false },
        afterBound: { value: 25, exclusive: false },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('is deterministic when property order changes and ignores removed or non-numeric leaves', () => {
    const before = object({
      z: num({ minimum: 0 }),
      a: object({ second: int({ maximum: 10 }), first: int({ minimum: -1 }) }),
      dropped: num({ minimum: 5 }),
      converted: num({ minimum: 1 }),
    });
    const shuffled = object({
      converted: num({ minimum: 1 }),
      a: object({ first: int({ minimum: -1 }), second: int({ maximum: 10 }) }),
      z: num({ minimum: 0 }),
      dropped: num({ minimum: 5 }),
    });
    const after = object({
      z: num({ minimum: 1 }),
      a: object({ first: int({ minimum: 0 }), second: int({ maximum: 5 }) }),
      converted: leaf('string'),
      added: num({ minimum: 99 }),
    });

    expect(compareModelNumericOutputBounds(before, after)).toEqual(
      compareModelNumericOutputBounds(shuffled, after),
    );
    expect(compareModelNumericOutputBounds(before, after).diagnostics).toMatchObject([
      { path: ['a', 'first'] },
      { path: ['a', 'second'] },
      { path: ['z'] },
    ]);
  });

  it('allows valid singleton closed intervals and returns inconclusive for conflicting intervals', () => {
    const valid = object({ exact: int({ minimum: 5, maximum: 5 }) });
    expect(compareModelNumericOutputBounds(object({ exact: int() }), valid)).toEqual({
      validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'tightened-maximum',
          path: ['exact'],
          afterBound: { value: 5, exclusive: false },
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'tightened-minimum',
          path: ['exact'],
          afterBound: { value: 5, exclusive: false },
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const conflicting: unknown[] = [
      object({ changed: num({ minimum: 2 }), bad: num({ minimum: 5, maximum: 4 }) }),
      object({ changed: num({ minimum: 2 }), bad: num({ exclusiveMinimum: 5, maximum: 5 }) }),
      object({ changed: num({ minimum: 2 }), bad: num({ minimum: 5, exclusiveMaximum: 5 }) }),
      object({
        changed: num({ minimum: 2 }),
        bad: num({ exclusiveMinimum: 5, exclusiveMaximum: 5 }),
      }),
    ];
    const base = object({ changed: num({ minimum: 0 }), bad: num() });
    for (const candidate of conflicting) {
      expect(compareModelNumericOutputBounds(base, candidate)).toEqual({
        validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('returns inconclusive without partial findings for nonfinite inputs, unsupported keywords, references, compositions, and invalid shapes', () => {
    const valid = object({
      ok: num({ minimum: 0 }),
      nested: object({ value: int({ maximum: 10 }) }),
    });
    const invalid: unknown[] = [
      object({ ok: num({ minimum: Number.NaN }) }),
      object({ ok: num({ minimum: Number.POSITIVE_INFINITY }) }),
      object({ ok: num({ maximum: Number.NEGATIVE_INFINITY }) }),
      object({ ok: num({ exclusiveMinimum: true }) }),
      object({ ok: num({ minimum: '0' }) }),
      object({ ok: num({ multipleOf: 2 }) }),
      object({ ok: { type: 'string', minLength: 1 } }),
      object({ ok: { type: 'array', items: { type: 'number' } } }),
      object({ ok: { type: 'number', enum: [1, 2] } }),
      object({ ok: { $ref: '#/$defs/Score' } }),
      object({ ok: { anyOf: [num({ minimum: 0 }), num({ maximum: 1 })] } }),
      object({ ok: { allOf: [num({ minimum: 0 })] } }),
      object({ ok: { oneOf: [int({ minimum: 0 })] } }),
      { $ref: '#/$defs/Output' },
      object({ nested: num({ minimum: 1 }) }),
    ];

    let deep: unknown = num({ minimum: 0 });
    for (let index = 0; index < 15; index++) {
      deep = object({ child: deep });
    }
    invalid.push(deep);

    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = { self: cyclic };
    invalid.push(cyclic);

    for (const [index, candidate] of invalid.entries()) {
      const forward = compareModelNumericOutputBounds(valid, candidate);
      const backward = compareModelNumericOutputBounds(candidate, valid);
      expect(forward, `forward case ${index}`).toEqual({
        validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
      expect(backward, `backward case ${index}`).toEqual({
        validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
