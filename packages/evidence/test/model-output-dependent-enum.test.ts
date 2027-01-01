import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_DEPENDENT_ENUM_VERSION,
  compareModelOutputDependentEnum,
} from '../src/model-output-dependent-enum.js';

const field = (type: string, values: readonly unknown[]) => ({ type, enum: values });
const schema = (
  properties: Record<string, unknown>,
  allOf: readonly unknown[] = [],
  required?: readonly string[],
) => ({
  type: 'object',
  properties,
  required: required ?? Object.keys(properties),
  ...(allOf.length ? { allOf } : {}),
});
const clause = (
  discriminator: string,
  value: unknown,
  dependent: string,
  values: readonly unknown[],
) => ({
  if: { properties: { [discriminator]: { const: value } }, required: [discriminator] },
  then: { properties: { [dependent]: { enum: values } } },
});

describe('ModelGuard dependent enum pair comparison', () => {
  it('finds exact newly admitted pairs when top-level enums do not change', () => {
    const properties = { kind: field('string', ['a', 'b']), mode: field('string', ['x', 'y']) };
    const before = schema(properties, [
      clause('kind', 'a', 'mode', ['x']),
      clause('kind', 'b', 'mode', ['y']),
    ]);
    const after = schema(properties, [
      clause('kind', 'a', 'mode', ['x', 'y']),
      clause('kind', 'b', 'mode', ['y']),
    ]);
    expect(compareModelOutputDependentEnum(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_DEPENDENT_ENUM_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-admitted-pair',
          discriminator: 'kind',
          discriminatorValue: 'a',
          dependentProperty: 'mode',
          dependentValue: 'y',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles swapped conditions, simultaneous restrictions, and overlapping clauses', () => {
    const props = { kind: field('string', ['a', 'b']), mode: field('string', ['x', 'y', 'z']) };
    const before = schema(props, [
      clause('kind', 'a', 'mode', ['x']),
      clause('kind', 'a', 'mode', ['x', 'y']),
    ]);
    const after = schema(props, [
      clause('kind', 'a', 'mode', ['x', 'y']),
      clause('kind', 'a', 'mode', ['x', 'y']),
    ]);
    expect(compareModelOutputDependentEnum(before, after).diagnostics).toEqual([
      {
        code: 'newly-admitted-pair',
        discriminator: 'kind',
        discriminatorValue: 'a',
        dependentProperty: 'mode',
        dependentValue: 'y',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(compareModelOutputDependentEnum(after, before).diagnostics).toEqual([]);
  });

  it('treats type-sensitive const equality and impossible branches precisely', () => {
    const props = { kind: field('string', ['1']), mode: field('string', ['x', 'y']) };
    const before = schema(props, [
      clause('kind', 1, 'mode', ['x']),
      clause('kind', 'missing', 'mode', ['x']),
    ]);
    const after = schema(props, [
      clause('kind', 1, 'mode', ['y']),
      clause('kind', 'missing', 'mode', ['x']),
    ]);
    expect(compareModelOutputDependentEnum(before, after).diagnostics).toEqual([]);
  });

  it('reports changes in base enum domains and keeps unchanged domains empty', () => {
    const before = schema({ kind: field('string', ['a']), mode: field('string', ['x']) });
    const after = schema({ kind: field('string', ['a', 'b']), mode: field('string', ['x', 'y']) });
    expect(compareModelOutputDependentEnum(before, after).diagnostics).toHaveLength(6);
    expect(compareModelOutputDependentEnum(after, after).diagnostics).toEqual([]);
  });

  it.each([
    [
      'missing required property',
      schema({ kind: field('string', ['a']), mode: field('string', ['x']) }, [], ['kind']),
    ],
    [
      'unsupported condition syntax',
      schema({ kind: field('string', ['a']), mode: field('string', ['x']) }, [
        {
          if: { properties: { kind: { enum: ['a'] } } },
          then: { properties: { mode: { enum: ['x'] } } },
        },
      ]),
    ],
    [
      'non finite enum',
      schema({ kind: field('string', ['a']), mode: field('number', [Infinity]) }),
    ],
    [
      'non scalar field',
      schema({ kind: { type: 'array', enum: ['a'] }, mode: field('string', ['x']) }),
    ],
  ])('returns inconclusive for %s', (_label, input) => {
    expect(compareModelOutputDependentEnum(input, input)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('returns inconclusive when candidate-pair enumeration would exceed its limit', () => {
    const vals = Array.from({ length: 150 }, (_, i) => `v${i}`);
    const input = schema({ kind: field('string', vals), mode: field('string', vals) });
    expect(compareModelOutputDependentEnum(input, input)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
