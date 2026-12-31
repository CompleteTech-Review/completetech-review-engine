import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_TUPLE_TAIL_VERSION,
  compareModelOutputTupleTails,
} from '../src/model-output-tuple-tail.js';

const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const tuple = (prefixItems: unknown[], options: { items?: boolean; maxItems?: number } = {}) => ({
  type: 'array',
  prefixItems,
  ...options,
});
const result = (diagnostics: unknown[]) => ({
  validatorVersion: MODEL_OUTPUT_TUPLE_TAIL_VERSION,
  status: 'complete',
  evidenceLevel: 'model_inferred',
  diagnostics,
});

describe('ModelGuard tuple tail comparison', () => {
  it('reports an open two-element prefix becoming closed with its property path and capacities', () => {
    expect(
      compareModelOutputTupleTails(
        object({ values: tuple([{ type: 'string' }, { type: 'number' }], { items: true }) }),
        object({ values: tuple([{ type: 'boolean' }, {}, {}], { items: false }) }),
      ),
    ).toEqual(
      result([
        {
          code: 'shortened-tuple-tail',
          path: ['values'],
          beforeCapacity: null,
          afterCapacity: 0,
          evidenceLevel: 'model_inferred',
        },
      ]),
    );
  });

  it('does not report an unchanged closed tuple', () => {
    const schema = object({ values: tuple([{}, {}], { items: false, maxItems: 8 }) });
    expect(compareModelOutputTupleTails(schema, schema)).toEqual(result([]));
  });

  it('reports a finite maxItems replacing an open tail', () => {
    expect(
      compareModelOutputTupleTails(
        object({ values: tuple([{}, {}], { items: true }) }),
        object({ values: tuple([{}, {}], { items: true, maxItems: 5 }) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'shortened-tuple-tail',
        path: ['values'],
        beforeCapacity: null,
        afterCapacity: 3,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats a redundant limit on a closed tail as equivalent', () => {
    expect(
      compareModelOutputTupleTails(
        object({ values: tuple([{}, {}], { items: false }) }),
        object({ values: tuple([{}, {}], { items: false, maxItems: 2 }) }),
      ),
    ).toEqual(result([]));
  });

  it('keeps a tail closed when the former maximum already prohibited extra elements', () => {
    expect(
      compareModelOutputTupleTails(
        object({ values: tuple([{}, {}], { items: true, maxItems: 2 }) }),
        object({ values: tuple([{}, {}], { items: false, maxItems: 2 }) }),
      ),
    ).toEqual(result([]));
  });

  it('calculates effective tail capacity when the old maximum already capped the tail', () => {
    expect(
      compareModelOutputTupleTails(
        object({ values: tuple([{}, {}], { items: true, maxItems: 7 }) }),
        object({ values: tuple([{}, {}], { items: true, maxItems: 5 }) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'shortened-tuple-tail',
        path: ['values'],
        beforeCapacity: 5,
        afterCapacity: 3,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('sorts nested paths deterministically regardless of property insertion order', () => {
    const before = object({ z: tuple([{}], { items: true }), a: object({ b: tuple([], {}) }) });
    const after = object({
      a: object({ b: tuple([], { items: false }) }),
      z: tuple([{}], { items: false }),
    });
    expect(compareModelOutputTupleTails(before, after).diagnostics).toEqual([
      {
        code: 'shortened-tuple-tail',
        path: ['a', 'b'],
        beforeCapacity: null,
        afterCapacity: 0,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'shortened-tuple-tail',
        path: ['z'],
        beforeCapacity: null,
        afterCapacity: 0,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it.each([
    ['missing prefixItems', { type: 'array', items: true }],
    ['non-boolean items', tuple([{}], { items: 'open' as unknown as boolean })],
    ['fractional maximum', { ...tuple([{}], { items: true }), maxItems: 1.5 }],
    ['unknown array keyword', { ...tuple([{}], { items: true }), minItems: 0 }],
    ['invalid prefixItems container', { type: 'array', prefixItems: {}, items: true }],
  ])('returns inconclusive for %s', (_label, malformed) => {
    expect(
      compareModelOutputTupleTails(object({ values: tuple([{}]) }), object({ values: malformed })),
    ).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('rejects incompatible retained shapes without returning partial findings', () => {
    expect(
      compareModelOutputTupleTails(
        object({ a: tuple([{}]), b: tuple([{}], { items: true }) }),
        object({ a: object({}), b: tuple([{}], { items: false }) }),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });
});
