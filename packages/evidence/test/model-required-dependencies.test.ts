import { describe, expect, it } from 'vitest';
import {
  MODEL_REQUIRED_DEPENDENCIES_VERSION,
  compareModelRequiredDependencies,
} from '../src/model-required-dependencies.js';

const object = (
  properties: Record<string, unknown>,
  options?: {
    required?: readonly string[];
    dependentRequired?: Record<string, unknown>;
  },
) => ({
  type: 'object',
  properties,
  ...(options?.required === undefined ? {} : { required: options.required }),
  ...(options?.dependentRequired === undefined
    ? {}
    : { dependentRequired: options.dependentRequired }),
});
const leaf = (type = 'string') => ({ type });

describe('ModelGuard dependentRequired comparison', () => {
  it('reports added and removed conditional obligations with direction preserved', () => {
    const before = object(
      {
        creditCard: leaf(),
        billingAddress: leaf(),
        coupon: leaf(),
        reason: leaf(),
      },
      {
        dependentRequired: {
          coupon: ['reason'],
        },
      },
    );
    const after = object(
      {
        creditCard: leaf(),
        billingAddress: leaf(),
        coupon: leaf(),
        reason: leaf(),
      },
      {
        dependentRequired: {
          creditCard: ['billingAddress'],
        },
      },
    );

    expect(compareModelRequiredDependencies(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-required-dependency',
          path: [],
          trigger: 'coupon',
          requiredProperty: 'reason',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'added-required-dependency',
          path: [],
          trigger: 'creditCard',
          requiredProperty: 'billingAddress',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats reordered dependentRequired arrays and trigger keys as equivalent', () => {
    const before = object(
      { a: leaf(), b: leaf(), c: leaf(), d: leaf() },
      {
        dependentRequired: {
          c: ['b', 'a'],
          a: ['d', 'c'],
        },
      },
    );
    const after = object(
      { d: leaf(), c: leaf(), b: leaf(), a: leaf() },
      {
        dependentRequired: {
          a: ['c', 'd'],
          c: ['a', 'b'],
        },
      },
    );

    expect(compareModelRequiredDependencies(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('tracks two independent triggers independently in deterministic order', () => {
    const before = object(
      {
        billingEmail: leaf(),
        company: leaf(),
        taxId: leaf(),
        vatCountry: leaf(),
      },
      {
        dependentRequired: {
          company: ['taxId'],
        },
      },
    );
    const after = object(
      {
        billingEmail: leaf(),
        company: leaf(),
        taxId: leaf(),
        vatCountry: leaf(),
      },
      {
        dependentRequired: {
          vatCountry: ['billingEmail', 'taxId'],
          company: ['vatCountry'],
        },
      },
    );

    expect(compareModelRequiredDependencies(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-required-dependency',
          path: [],
          trigger: 'company',
          requiredProperty: 'taxId',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'added-required-dependency',
          path: [],
          trigger: 'company',
          requiredProperty: 'vatCountry',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'added-required-dependency',
          path: [],
          trigger: 'vatCountry',
          requiredProperty: 'billingEmail',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'added-required-dependency',
          path: [],
          trigger: 'vatCountry',
          requiredProperty: 'taxId',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores self references in dependentRequired', () => {
    const before = object({ token: leaf(), scope: leaf() });
    const after = object(
      { token: leaf(), scope: leaf() },
      {
        dependentRequired: {
          token: ['token', 'scope'],
        },
      },
    );

    expect(compareModelRequiredDependencies(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'added-required-dependency',
          path: [],
          trigger: 'token',
          requiredProperty: 'scope',
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const selfOnly = object(
      { token: leaf(), scope: leaf() },
      { dependentRequired: { token: ['token'] } },
    );
    expect(compareModelRequiredDependencies(before, selfOnly).diagnostics).toEqual([]);
    expect(compareModelRequiredDependencies(selfOnly, before).diagnostics).toEqual([]);
  });

  it('keeps unconditional required keys separate from conditional obligations', () => {
    const before = object({ a: leaf(), b: leaf() }, { required: ['b'] });
    const after = object({ a: leaf(), b: leaf() }, { dependentRequired: { a: ['b'] } });
    expect(compareModelRequiredDependencies(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    expect(compareModelRequiredDependencies(after, before)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const stillRequired = object(
      { a: leaf(), b: leaf() },
      { required: ['b'], dependentRequired: { a: ['b'] } },
    );
    expect(compareModelRequiredDependencies(before, stillRequired).diagnostics).toEqual([]);
    expect(compareModelRequiredDependencies(stillRequired, before).diagnostics).toEqual([]);
  });

  it('compares nested inline objects with segment paths', () => {
    const before = object({
      'billing.info': object({ a: leaf(), b: leaf() }),
      billing: object({ info: object({ a: leaf(), b: leaf() }) }),
    });
    const after = object({
      'billing.info': object({ a: leaf(), b: leaf() }, { dependentRequired: { a: ['b'] } }),
      billing: object({
        info: object({ a: leaf(), b: leaf() }, { dependentRequired: { a: ['b'] } }),
      }),
    });

    expect(compareModelRequiredDependencies(before, after).diagnostics).toEqual([
      {
        code: 'added-required-dependency',
        path: ['billing', 'info'],
        trigger: 'a',
        requiredProperty: 'b',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'added-required-dependency',
        path: ['billing.info'],
        trigger: 'a',
        requiredProperty: 'b',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it.each([
    ['non-object dependentRequired', object({ a: leaf() }, { dependentRequired: [] as never })],
    [
      'non-array trigger target',
      object({ a: leaf(), b: leaf() }, { dependentRequired: { a: 'b' } }),
    ],
    ['undeclared trigger key', object({ a: leaf() }, { dependentRequired: { missing: ['a'] } })],
    ['undeclared target key', object({ a: leaf() }, { dependentRequired: { a: ['missing'] } })],
    [
      'duplicate target key',
      object({ a: leaf(), b: leaf() }, { dependentRequired: { a: ['b', 'b'] } }),
    ],
    ['non-string target key', object({ a: leaf(), b: leaf() }, { dependentRequired: { a: [42] } })],
    [
      'external $ref',
      { type: 'object', properties: { a: leaf() }, $ref: 'https://example.com/schema.json' },
    ],
    ['local $ref', { type: 'object', properties: { a: leaf() }, $ref: '#/$defs/item' }],
    ['composition allOf', { type: 'object', properties: { a: leaf() }, allOf: [] }],
    ['composition anyOf', { type: 'object', properties: { a: leaf() }, anyOf: [] }],
    ['composition oneOf', { type: 'object', properties: { a: leaf() }, oneOf: [] }],
    [
      'legacy dependencies keyword',
      { type: 'object', properties: { a: leaf(), b: leaf() }, dependencies: { a: ['b'] } },
    ],
    [
      'unsupported dependentSchemas keyword',
      { type: 'object', properties: { a: leaf() }, dependentSchemas: { a: {} } },
    ],
    ['malformed child schema', object({ bad: { type: 'string', minLength: 1 } })],
  ])('returns inconclusive for %s', (_label, schema) => {
    expect(compareModelRequiredDependencies(schema, object({ a: leaf() }))).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns inconclusive for incompatible retained object and leaf shapes', () => {
    const before = object({ nested: object({ a: leaf() }) });
    const after = object({ nested: leaf('string') });
    expect(compareModelRequiredDependencies(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_DEPENDENCIES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns inconclusive when a schema exceeds the traversal depth limit', () => {
    let schema: unknown = object({});
    for (let index = 0; index < 13; index++) schema = object({ child: schema });
    expect(compareModelRequiredDependencies(schema, schema)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
