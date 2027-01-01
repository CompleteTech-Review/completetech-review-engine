import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
  compareModelOutputEnumLengthFit,
} from '../src/model-output-enum-length-fit.js';

const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };

const str = (constraints: Record<string, unknown> = {}) => ({
  type: 'string',
  ...constraints,
});

const inconclusiveResult = {
  validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
} as const;

describe('ModelGuard string enum length fit comparison', () => {
  it('reports a formerly viable required string enum that becomes empty and omits literal values', () => {
    const before = object(
      { secretToken: str({ enum: ['sensitive-a', 'sensitive-bb'], minLength: 1, maxLength: 12 }) },
      ['secretToken'],
    );
    const after = object(
      { secretToken: str({ enum: ['sensitive-a', 'sensitive-bb'], minLength: 13, maxLength: 20 }) },
      ['secretToken'],
    );
    const result = compareModelOutputEnumLengthFit(before, after);
    expect(result).toEqual({
      validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-required-string-enum',
          path: ['secretToken'],
          excludedCount: 2,
          belowMinLengthCount: 2,
          aboveMaxLengthCount: 0,
          minLength: 13,
          maxLength: 20,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('sensitive-a');
    expect(JSON.stringify(result)).not.toContain('sensitive-bb');
  });

  it('counts Unicode code points for astral characters and combining marks', () => {
    // '😀' is 2 UTF-16 code units but 1 Unicode code point.
    // 'e\u0301' is 2 Unicode code points (not NFC-collapsed).
    const before = object(
      {
        emoji: str({ enum: ['😀'], minLength: 1, maxLength: 2 }),
        combining: str({ enum: ['e\u0301'], minLength: 1, maxLength: 2 }),
      },
      ['emoji', 'combining'],
    );
    const after = object(
      {
        emoji: str({ enum: ['😀'], minLength: 2, maxLength: 3 }),
        combining: str({ enum: ['e\u0301'], maxLength: 1 }),
      },
      ['emoji', 'combining'],
    );
    expect(compareModelOutputEnumLengthFit(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-required-string-enum',
          path: ['combining'],
          excludedCount: 1,
          belowMinLengthCount: 0,
          aboveMaxLengthCount: 1,
          maxLength: 1,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'newly-impossible-required-string-enum',
          path: ['emoji'],
          excludedCount: 1,
          belowMinLengthCount: 1,
          aboveMaxLengthCount: 0,
          minLength: 2,
          maxLength: 3,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps mixed valid and invalid members viable, including astral values fitting minLength', () => {
    const before = object(
      {
        mixed: str({ enum: ['a', 'ok', 'too-long'], minLength: 1, maxLength: 10 }),
        astralFits: str({ enum: ['😀'], minLength: 1, maxLength: 1 }),
      },
      ['mixed', 'astralFits'],
    );
    const after = object(
      {
        mixed: str({ enum: ['a', 'ok', 'too-long'], minLength: 2, maxLength: 3 }),
        astralFits: str({ enum: ['😀'], minLength: 1, maxLength: 1 }),
      },
      ['mixed', 'astralFits'],
    );
    expect(compareModelOutputEnumLengthFit(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('retains empty strings when allowed by zero bounds and reports when zero bounds exclude them', () => {
    const before = object(
      {
        allowedEmpty: str({ enum: [''], minLength: 0, maxLength: 0 }),
        forbiddenEmpty: str({ enum: [''], minLength: 0, maxLength: 0 }),
      },
      ['allowedEmpty', 'forbiddenEmpty'],
    );
    const after = object(
      {
        allowedEmpty: str({ enum: [''], minLength: 0, maxLength: 0 }),
        forbiddenEmpty: str({ enum: [''], minLength: 1 }),
      },
      ['allowedEmpty', 'forbiddenEmpty'],
    );
    expect(compareModelOutputEnumLengthFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-string-enum',
        path: ['forbiddenEmpty'],
        excludedCount: 1,
        belowMinLengthCount: 1,
        aboveMaxLengthCount: 0,
        minLength: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports mixed below-min and above-max excluded counts accurately', () => {
    const before = object(
      { code: str({ enum: ['a', 'abcd', 'abcde'], minLength: 1, maxLength: 5 }) },
      ['code'],
    );
    const after = object(
      { code: str({ enum: ['a', 'abcd', 'abcde'], minLength: 2, maxLength: 3 }) },
      ['code'],
    );
    expect(compareModelOutputEnumLengthFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-string-enum',
        path: ['code'],
        excludedCount: 3,
        belowMinLengthCount: 1,
        aboveMaxLengthCount: 2,
        minLength: 2,
        maxLength: 3,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores pre-existing contradictions and optional fields', () => {
    const before = object(
      {
        alreadyEmpty: str({ enum: ['x'], minLength: 3 }),
        alreadyInverted: str({ minLength: 5, maxLength: 2 }),
        stillOptional: str({ enum: ['x'], maxLength: 5 }),
      },
      ['alreadyEmpty', 'alreadyInverted'],
    );
    const after = object(
      {
        alreadyEmpty: str({ enum: ['xy'], minLength: 4 }),
        alreadyInverted: str({ enum: ['abcd'], minLength: 5, maxLength: 2 }),
        stillOptional: str({ enum: ['x'], minLength: 3 }),
      },
      ['alreadyEmpty', 'alreadyInverted'],
    );
    expect(compareModelOutputEnumLengthFit(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports when an optional impossible field becomes required and supports nested object paths', () => {
    const before = object({
      nested: object({
        becomesRequired: str({ enum: ['x'], minLength: 2 }),
      }),
    });
    const after = object({
      nested: object(
        {
          becomesRequired: str({ enum: ['x'], minLength: 2 }),
        },
        ['becomesRequired'],
      ),
    });
    expect(compareModelOutputEnumLengthFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-string-enum',
        path: ['nested', 'becomesRequired'],
        excludedCount: 1,
        belowMinLengthCount: 1,
        aboveMaxLengthCount: 0,
        minLength: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores added and removed properties', () => {
    const before = object({ removed: str({ enum: ['x'], minLength: 2 }) }, ['removed']);
    const after = object({ added: str({ enum: ['y'], minLength: 2 }) }, ['added']);
    expect(compareModelOutputEnumLengthFit(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('returns inconclusive for unsupported combinators, unresolved references, unions, or invalid schemas', () => {
    const valid = object({ field: str({ enum: ['ok'], minLength: 1 }) }, ['field']);
    for (const unsupported of [
      object({ field: { anyOf: [str({ enum: ['a'] }), str({ enum: ['b'] })] } }),
      object({ field: { oneOf: [str({ enum: ['a'] })] } }),
      object({ field: { allOf: [str({ minLength: 1 })] } }),
      object({ field: { $ref: '#/$defs/status' } }),
      object({ field: { type: ['string', 'null'], enum: ['a'], minLength: 2 } }),
      object({ field: str({ enum: ['a'], pattern: '^[a-z]+$' }) }),
      object({ field: str({ enum: [] }) }),
      object({ field: str({ enum: ['a', 1] }) }),
      object({ field: str({ enum: ['a'], minLength: -1 }) }),
      object({ field: str({ enum: ['a'], maxLength: 1.5 }) }),
      { type: 'object', properties: { field: str() }, required: ['missing'] },
      { type: 'object', properties: { field: str() }, additionalProperties: false },
    ]) {
      expect(compareModelOutputEnumLengthFit(valid, unsupported)).toEqual(inconclusiveResult);
    }
  });

  it('returns inconclusive for oversized or cyclic inputs', () => {
    const valid = object({ field: str({ enum: ['ok'] }) }, ['field']);
    const cyclic: Record<string, unknown> = { type: 'object', properties: {} };
    (cyclic.properties as Record<string, unknown>).self = cyclic;
    expect(compareModelOutputEnumLengthFit(valid, cyclic)).toEqual(inconclusiveResult);

    const longString = object({ field: str({ enum: ['a'.repeat(513)] }) }, ['field']);
    expect(compareModelOutputEnumLengthFit(valid, longString)).toEqual(inconclusiveResult);
  });
});
