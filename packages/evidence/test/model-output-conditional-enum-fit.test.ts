import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION,
  compareModelOutputConditionalEnumFit,
} from '../src/model-output-conditional-enum-fit.js';

const property = (type: string, values: unknown[]) => ({ type, enum: values });
const rule = (value: unknown, target: string, allowed: unknown[]) => ({
  if: { properties: { kind: { const: value } }, required: ['kind'] },
  then: { properties: { [target]: { enum: allowed } } },
});
const schema = (
  options: {
    kinds?: unknown[];
    targetValues?: unknown[];
    required?: string[];
    rules?: unknown[];
    extra?: Record<string, unknown>;
  } = {},
) => ({
  type: 'object',
  properties: {
    kind: property('string', options.kinds ?? ['a', 'b']),
    result: property('string', options.targetValues ?? ['x', 'y']),
    ...options.extra,
  },
  required: options.required ?? ['kind', 'result'],
  allOf: options.rules ?? [rule('a', 'result', ['x'])],
});
const finding = (value: unknown, target = 'result') => ({
  code: 'newly-impossible-required-value',
  discriminatorPath: ['kind'],
  discriminatorValue: value,
  targetPath: [target],
  evidenceLevel: 'model_inferred',
});
const inconclusive = {
  validatorVersion: MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard conditional enum fit', () => {
  it('reports only a retained required branch whose finite intersection becomes empty', () => {
    expect(compareModelOutputConditionalEnumFit(schema(), schema({ targetValues: ['y'] }))).toEqual(
      {
        validatorVersion: MODEL_OUTPUT_CONDITIONAL_ENUM_FIT_VERSION,
        status: 'complete',
        evidenceLevel: 'model_inferred',
        diagnostics: [finding('a')],
      },
    );
  });

  it('keeps an overlapping intersection feasible and ignores a disjoint preexisting branch', () => {
    const before = schema({ rules: [rule('a', 'result', ['x', 'y']), rule('b', 'result', ['x'])] });
    const after = schema({
      targetValues: ['x'],
      rules: [rule('a', 'result', ['x']), rule('b', 'result', ['x'])],
    });
    expect(compareModelOutputConditionalEnumFit(before, after).diagnostics).toEqual([]);
    expect(
      compareModelOutputConditionalEnumFit(
        schema({ rules: [rule('a', 'result', ['y'])] }),
        schema({ targetValues: ['x'] }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('uses type-sensitive values and ignores removed discriminator options and unrelated branches', () => {
    const before = schema({
      extra: { count: property('number', [1]) },
      rules: [rule('a', 'result', ['x']), rule('b', 'result', ['x'])],
    });
    const after = schema({
      kinds: ['a'],
      targetValues: ['x'],
      extra: { count: property('number', [2]) },
      rules: [rule('a', 'result', ['x']), rule('b', 'result', ['x'])],
    });
    expect(compareModelOutputConditionalEnumFit(before, after).diagnostics).toEqual([]);
    const numeric = {
      type: 'object',
      properties: { kind: property('number', [1]), result: property('string', ['x', 'y']) },
      required: ['kind', 'result'],
      allOf: [rule(1, 'result', ['x'])],
    };
    const numericAfter = {
      ...numeric,
      properties: { ...numeric.properties, result: property('string', ['y']) },
    };
    expect(compareModelOutputConditionalEnumFit(numeric, numericAfter).diagnostics).toEqual([
      finding(1),
    ]);
  });

  it('preserves missing and optional target distinctions', () => {
    expect(
      compareModelOutputConditionalEnumFit(
        schema({ required: ['kind'] }),
        schema({ required: ['kind'], targetValues: ['y'] }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareModelOutputConditionalEnumFit(
        schema(),
        schema({ required: ['kind'], targetValues: ['y'] }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('accepts literal singleton enum conditions and is stable under schema permutations', () => {
    const one = rule('a', 'result', ['x']);
    const two = rule('b', 'result', ['y']);
    const before = schema({ rules: [one, two] });
    const after = schema({ targetValues: ['y'], rules: [two, one] });
    const result = compareModelOutputConditionalEnumFit(before, after);
    expect(result.diagnostics).toEqual([finding('a')]);
    const singleton = {
      if: { properties: { kind: { enum: ['a'] } }, required: ['kind'] },
      then: { properties: { result: { enum: ['x'] } } },
    };
    expect(
      compareModelOutputConditionalEnumFit(
        schema({ rules: [singleton] }),
        schema({ targetValues: ['y'], rules: [singleton] }),
      ).diagnostics,
    ).toEqual([finding('a')]);
  });

  it('rejects malformed, incomplete, ambiguous, nested, and unsupported inputs without partial findings', () => {
    const cases: unknown[] = [
      null,
      schema({
        rules: [
          rule('a', 'result', ['x']),
          {
            if: { properties: { kind: { enum: ['a', 'b'] } }, required: ['kind'] },
            then: { properties: { result: { enum: ['x'] } } },
          },
        ],
      }),
      schema({
        rules: [
          {
            if: {
              properties: { kind: { const: 'a', enum: ['b'] } },
              required: ['kind'],
            },
            then: { properties: { result: { enum: ['x'] } } },
          },
        ],
      }),
      schema({ rules: [rule('a', 'missing', ['x'])] }),
      schema({ rules: [rule('a', 'result', ['x']), rule('a', 'result', ['y'])] }),
      { ...schema(), anyOf: [] },
      { ...schema(), properties: { ...schema().properties, result: { type: 'string', enum: [] } } },
      {
        ...schema(),
        properties: { ...schema().properties, result: { type: 'array', enum: ['x'] } },
      },
    ];
    for (const value of cases)
      expect(compareModelOutputConditionalEnumFit(value, schema())).toEqual(inconclusive);
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(compareModelOutputConditionalEnumFit(cycle, schema())).toEqual(inconclusive);
    expect(
      compareModelOutputConditionalEnumFit(schema(), { ...schema(), additionalProperties: false }),
    ).toEqual(inconclusive);
  });

  it('enforces exact depth, width, and string bounds', () => {
    expect(
      compareModelOutputConditionalEnumFit(
        schema({ extra: { extra: property('string', ['s'.repeat(512)]) } }),
        schema({ extra: { extra: property('string', ['s'.repeat(512)]) } }),
      ).status,
    ).toBe('complete');
    expect(
      compareModelOutputConditionalEnumFit(
        schema({ extra: { ['s'.repeat(513)]: property('string', ['v']) } }),
        schema(),
      ).status,
    ).toBe('inconclusive');
    const tooWide = {
      ...schema(),
      properties: Object.fromEntries(
        Array.from({ length: 1001 }, (_, i) => [`p${i}`, property('string', ['v'])]),
      ),
    };
    expect(compareModelOutputConditionalEnumFit(tooWide, schema()).status).toBe('inconclusive');
    let deep: unknown = property('string', ['v']);
    for (let i = 0; i < 13; i++) deep = { nested: deep };
    expect(compareModelOutputConditionalEnumFit(deep, schema()).status).toBe('inconclusive');
  });
});
