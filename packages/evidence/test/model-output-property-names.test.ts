import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
  compareModelOutputPropertyNames,
} from '../src/model-output-property-names.js';

const object = (
  properties: Record<string, unknown> = {},
  options: Record<string, unknown> = {},
) => ({
  type: 'object',
  properties,
  ...options,
});
const field = (type: string) => ({ type });

describe('ModelGuard output propertyNames constraints', () => {
  it('detects lost propertyNames restriction when dictionary value type is retained', () => {
    const before = object({
      headers: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { enum: ['x-trace-id', 'x-request-id'], minLength: 10, maxLength: 12 },
        },
      ),
    });
    const after = object({
      headers: object(
        {},
        {
          additionalProperties: field('string'),
        },
      ),
    });

    const result = compareModelOutputPropertyNames(before, after);
    expect(result).toEqual({
      validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-property-name-constraint',
          path: ['headers'],
          constraintKind: 'enum',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-property-name-constraint',
          path: ['headers'],
          constraintKind: 'maxLength',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-property-name-constraint',
          path: ['headers'],
          constraintKind: 'minLength',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps propertyNames distinct from additionalProperties value changes', () => {
    const before = object({
      scores: object(
        {},
        {
          additionalProperties: field('integer'),
          propertyNames: { minLength: 2, maxLength: 16 },
        },
      ),
    });
    const after = object({
      scores: object(
        {},
        {
          additionalProperties: field('number'),
          propertyNames: { minLength: 2, maxLength: 16 },
        },
      ),
    });

    expect(compareModelOutputPropertyNames(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('treats reordered enums, duplicate enum names, equivalent limits, and narrower bounds as clean', () => {
    const before = object({
      labels: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: {
            enum: ['alpha', 'beta', 'gamma'],
            minLength: 0,
            maxLength: 10,
          },
        },
      ),
      tags: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { minLength: 2, maxLength: 8 },
        },
      ),
    });
    const after = object({
      tags: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { minLength: 3, maxLength: 6 },
        },
      ),
      labels: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: {
            enum: ['beta', 'alpha', 'alpha'],
            maxLength: 10,
          },
        },
      ),
    });

    expect(compareModelOutputPropertyNames(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports widened key lengths and added permitted names without inferring compatibility from overlap', () => {
    const before = object({
      flags: object(
        {},
        {
          additionalProperties: field('boolean'),
          propertyNames: {
            enum: ['aa', 'bb'],
            minLength: 2,
            maxLength: 2,
          },
        },
      ),
    });
    const after = object({
      flags: object(
        {},
        {
          additionalProperties: field('boolean'),
          propertyNames: {
            enum: ['aa', 'bb', 'cc', 'dd'],
            minLength: 1,
            maxLength: 5,
          },
        },
      ),
    });

    const result = compareModelOutputPropertyNames(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'added-permitted-property-names',
        path: ['flags'],
        constraintKind: 'enum',
        addedCount: 2,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-key-max-length',
        path: ['flags'],
        constraintKind: 'maxLength',
        beforeMaxLength: 2,
        afterMaxLength: 5,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'widened-key-min-length',
        path: ['flags'],
        constraintKind: 'minLength',
        beforeMinLength: 2,
        afterMinLength: 1,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps prompt-like or actual enum name values out of diagnostics', () => {
    const secretLikeName = 'prompt-canary-value-should-not-leak';
    const before = object({
      meta: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { enum: ['safe'] },
        },
      ),
    });
    const after = object({
      meta: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { enum: ['safe', secretLikeName] },
        },
      ),
    });

    const serialized = JSON.stringify(compareModelOutputPropertyNames(before, after));
    expect(serialized).not.toContain(secretLikeName);
  });

  it('compares nested dictionaries and emits stable paths across property order and punctuation', () => {
    const before = object({
      outer: object(
        {
          'a/b~c': object(
            {},
            {
              additionalProperties: field('string'),
              propertyNames: { minLength: 3 },
            },
          ),
        },
        {
          additionalProperties: field('string'),
          propertyNames: { maxLength: 4 },
        },
      ),
    });
    const after = object({
      outer: object(
        {
          'a/b~c': object({}, { additionalProperties: field('string') }),
        },
        {
          additionalProperties: field('string'),
          propertyNames: { maxLength: 8 },
        },
      ),
    });

    expect(compareModelOutputPropertyNames(before, after).diagnostics).toEqual([
      {
        code: 'widened-key-max-length',
        path: ['outer'],
        constraintKind: 'maxLength',
        beforeMaxLength: 4,
        afterMaxLength: 8,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-property-name-constraint',
        path: ['outer', 'a/b~c'],
        constraintKind: 'minLength',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores conversion to a closed object', () => {
    const before = object({
      config: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { enum: ['a', 'b'] },
        },
      ),
    });
    const after = object({
      config: object({}, { additionalProperties: false }),
    });

    expect(compareModelOutputPropertyNames(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('treats removal of explicit propertyNames constraint to empty object as removed restriction', () => {
    const before = object({
      config: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { minLength: 2 },
        },
      ),
    });
    const after = object({
      config: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: {},
        },
      ),
    });

    expect(compareModelOutputPropertyNames(before, after).diagnostics).toEqual([
      {
        code: 'removed-property-name-constraint',
        path: ['config'],
        constraintKind: 'minLength',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for cyclic inputs', () => {
    const cyclic: Record<string, unknown> = { type: 'object', properties: {} };
    (cyclic.properties as Record<string, unknown>).self = cyclic;

    expect(compareModelOutputPropertyNames(cyclic, object())).toEqual({
      validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns inconclusive for unsupported references, patterns, non-string enums, and malformed bounds', () => {
    const valid = object({
      labels: object(
        {},
        {
          additionalProperties: field('string'),
          propertyNames: { enum: ['a'] },
        },
      ),
    });

    for (const candidate of [
      object({ labels: { $ref: '#/$defs/Labels' } }),
      object({
        labels: object(
          {},
          { additionalProperties: field('string'), propertyNames: { $ref: '#/$defs/Key' } },
        ),
      }),
      object({
        labels: object(
          {},
          { additionalProperties: field('string'), propertyNames: { pattern: '^[a-z]+$' } },
        ),
      }),
      object({
        labels: object(
          {},
          { additionalProperties: field('string'), propertyNames: { enum: ['a', 1] } },
        ),
      }),
      object({
        labels: object({}, { additionalProperties: field('string'), propertyNames: { enum: [] } }),
      }),
      object({
        labels: object(
          {},
          { additionalProperties: field('string'), propertyNames: { minLength: 5, maxLength: 2 } },
        ),
      }),
      object({
        labels: object(
          {},
          { additionalProperties: field('string'), propertyNames: { minLength: -1 } },
        ),
      }),
      object({
        labels: object(
          {},
          { additionalProperties: field('string'), propertyNames: { maxLength: 1.5 } },
        ),
      }),
      object({ labels: field('string') }),
    ]) {
      expect(compareModelOutputPropertyNames(valid, candidate)).toEqual({
        validatorVersion: MODEL_OUTPUT_PROPERTY_NAMES_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });
});
