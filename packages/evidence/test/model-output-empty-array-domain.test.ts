import { describe, expect, it } from 'vitest';
import { compareModelOutputEmptyArrayDomain } from '../src/model-output-empty-array-domain.js';

const schema = (properties: Record<string, unknown>, required?: string[]) => ({
  type: 'object',
  properties,
  ...(required ? { required } : {}),
});
const array = (items: Record<string, unknown>, options: Record<string, unknown> = {}) => ({
  type: 'array',
  items,
  ...options,
});
const enumItems = (type: unknown, values: unknown[]) => ({ type, enum: values });

describe('ModelGuard output empty array domain', () => {
  it('reports a newly impossible required array after the finite enum shrinks', () => {
    expect(
      compareModelOutputEmptyArrayDomain(
        schema(
          {
            values: array(enumItems('string', ['a', 'b', 'c']), { minItems: 3, uniqueItems: true }),
          },
          ['values'],
        ),
        schema(
          { values: array(enumItems('string', ['a', 'b']), { minItems: 3, uniqueItems: true }) },
          ['values'],
        ),
      ).diagnostics,
    ).toEqual([
      {
        code: 'newly-impossible-required-property',
        property: 'values',
        minimum: 3,
        distinctValues: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('allows equality at capacity and ignores a dropped uniqueness requirement', () => {
    const before = schema(
      { values: array(enumItems('string', ['a', 'b']), { minItems: 2, uniqueItems: true }) },
      ['values'],
    );
    expect(compareModelOutputEmptyArrayDomain(before, before)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compareModelOutputEmptyArrayDomain(
        before,
        schema({ values: array(enumItems('string', ['a']), { minItems: 2 }) }, ['values']),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('distinguishes already impossible and optional properties', () => {
    const impossible = schema(
      { values: array(enumItems('string', ['a']), { minItems: 2, uniqueItems: true }) },
      ['values'],
    );
    expect(compareModelOutputEmptyArrayDomain(impossible, impossible).diagnostics).toEqual([
      {
        code: 'already-impossible-property',
        property: 'values',
        minimum: 2,
        distinctValues: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compareModelOutputEmptyArrayDomain(
        schema({
          values: array(enumItems('string', ['a', 'b']), { minItems: 2, uniqueItems: true }),
        }),
        schema({ values: array(enumItems('string', ['a']), { minItems: 2, uniqueItems: true }) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'optional-property-invalid-when-present',
        property: 'values',
        minimum: 2,
        distinctValues: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('counts mixed primitive values by JSON type and accepts nullable members explicitly', () => {
    expect(
      compareModelOutputEmptyArrayDomain(
        schema(
          {
            values: array(enumItems(['string', 'integer', 'null'], ['x', 1, null]), {
              minItems: 4,
              uniqueItems: true,
            }),
          },
          ['values'],
        ),
        schema(
          {
            values: array(enumItems(['string', 'integer', 'null'], ['x', 1, null]), {
              minItems: 4,
              uniqueItems: true,
            }),
          },
          ['values'],
        ),
      ).diagnostics,
    ).toEqual([
      {
        code: 'already-impossible-property',
        property: 'values',
        minimum: 4,
        distinctValues: 3,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for compositions and malformed duplicate enum values', () => {
    const valid = schema({
      values: array(enumItems('string', ['a', 'b']), { minItems: 3, uniqueItems: true }),
    });
    for (const after of [
      schema({
        values: { anyOf: [array(enumItems('string', ['a']), { minItems: 3, uniqueItems: true })] },
      }),
      schema({
        values: array(enumItems('string', ['a', 'a']), { minItems: 3, uniqueItems: true }),
      }),
    ]) {
      expect(compareModelOutputEmptyArrayDomain(valid, after)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
