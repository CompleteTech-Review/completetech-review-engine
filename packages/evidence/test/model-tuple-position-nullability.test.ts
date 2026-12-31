import { describe, expect, it } from 'vitest';
import {
  MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
  compareModelTuplePositionNullability,
} from '../src/model-tuple-position-nullability.js';

const root = (schema: Record<string, unknown>) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  ...schema,
});
const tuple = (prefixItems: readonly unknown[], items: boolean) => ({
  type: 'array',
  prefixItems,
  items,
});
const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };
const leaf = (type: string | readonly string[]) => ({ type });

const nullableLoss = (
  path: readonly { kind: 'property'; name: string }[] | readonly unknown[],
) => ({
  code: 'removed-null-alternative',
  path,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard tuple position nullability comparison', () => {
  it('detects removed null when union order changes and primitive type stays the same', () => {
    const before = root(tuple([leaf(['null', 'string'])], false));
    const after = root(tuple([leaf(['string'])], false));

    expect(compareModelTuplePositionNullability(before, after)).toEqual({
      validatorVersion: MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [nullableLoss([{ kind: 'tuple', index: 0 }])],
    });
  });

  it('reports a later retained slot by its zero-based tuple index', () => {
    const before = root(tuple([leaf('string'), leaf(['number', 'null'])], false));
    const after = root(tuple([leaf('string'), leaf('number')], false));
    expect(compareModelTuplePositionNullability(before, after).diagnostics).toEqual([
      nullableLoss([{ kind: 'tuple', index: 1 }]),
    ]);
  });

  it('does not report nullability changes on plain object properties', () => {
    const before = root(
      object({
        name: leaf(['string', 'null']),
        nested: object({ label: leaf(['string', 'null']) }),
      }),
    );
    const after = root(object({ name: leaf('string'), nested: object({ label: leaf('string') }) }));

    expect(compareModelTuplePositionNullability(before, after)).toEqual({
      validatorVersion: MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('accepts a singleton primitive type array at a retained position', () => {
    const before = root(tuple([leaf(['string'])], false));
    const after = root(tuple([leaf(['string'])], false));

    expect(compareModelTuplePositionNullability(before, after)).toEqual({
      validatorVersion: MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('keeps equal property names in separate object paths distinct', () => {
    const before = root(
      object({
        left: object({ pair: tuple([leaf(['string', 'null'])], false) }),
        right: object({ pair: tuple([leaf(['number', 'null'])], false) }),
      }),
    );
    const after = root(
      object({
        left: object({ pair: tuple([leaf('string')], false) }),
        right: object({ pair: tuple([leaf(['number', 'null'])], false) }),
      }),
    );
    expect(compareModelTuplePositionNullability(before, after).diagnostics).toEqual([
      nullableLoss([
        { kind: 'property', name: 'left' },
        { kind: 'property', name: 'pair' },
        { kind: 'tuple', index: 0 },
      ]),
    ]);
  });

  it('does not report an added nullable alternative or a presence-only change', () => {
    const before = root(object({ values: tuple([leaf('string')], false) }, ['values']));
    const after = root(object({ values: tuple([leaf(['null', 'string'])], false) }));
    expect(compareModelTuplePositionNullability(before, after).diagnostics).toEqual([]);
  });

  it('does not compare a position removed from the tuple', () => {
    const before = root(tuple([leaf('string'), leaf(['number', 'null'])], false));
    const after = root(tuple([leaf('string')], false));
    expect(compareModelTuplePositionNullability(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for composed item schemas', () => {
    const valid = root(tuple([leaf(['string', 'null'])], false));
    const composed = root(tuple([{ anyOf: [leaf('string'), leaf('null')] }], false));
    expect(compareModelTuplePositionNullability(valid, composed)).toEqual({
      validatorVersion: MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
