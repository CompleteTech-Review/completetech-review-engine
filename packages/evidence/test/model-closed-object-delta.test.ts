import { describe, expect, it } from 'vitest';
import {
  MODEL_CLOSED_OBJECT_DELTA_VERSION,
  compareModelClosedObjectSchemas,
} from '../src/model-closed-object-delta.js';

const object = (properties: Record<string, unknown>, additionalProperties?: unknown) => ({
  type: 'object',
  properties,
  ...(additionalProperties === undefined ? {} : { additionalProperties }),
});
const leaf = (type: string) => ({ type });

describe('ModelGuard additionalProperties delta', () => {
  it('reports both transitions with segment paths, including dotted names', () => {
    const before = object({
      'audit.log': object({ entry: leaf('string') }, false),
      nested: object({ loose: leaf('number') }),
    });
    const after = object({
      'audit.log': object({ entry: leaf('string') }),
      nested: object({ loose: leaf('number') }, false),
    });

    expect(compareModelClosedObjectSchemas(before, after)).toEqual({
      validatorVersion: MODEL_CLOSED_OBJECT_DELTA_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'ceased-rejecting-extra-keys',
          path: ['audit.log'],
          evidenceLevel: 'model_inferred',
        },
        { code: 'newly-rejects-extra-keys', path: ['nested'], evidenceLevel: 'model_inferred' },
      ],
    });
  });

  it('treats omission and true as equivalent and reports unchanged siblings only once', () => {
    const before = object({ a: object({}), b: object({}, false), c: object({}) });
    const after = object({ a: object({}, true), b: object({}, false), c: object({}, false) });
    expect(compareModelClosedObjectSchemas(before, after).diagnostics).toEqual([
      { code: 'newly-rejects-extra-keys', path: ['c'], evidenceLevel: 'model_inferred' },
    ]);
  });

  it('keeps nested paths unambiguous and ignores added or removed objects', () => {
    const before = object({ metrics: object({ latency: object({}) }), added: object({}) });
    const after = object({
      metrics: object({ latency: object({}, false) }),
      removed: object({}, false),
    });
    expect(compareModelClosedObjectSchemas(before, after).diagnostics).toEqual([
      {
        code: 'newly-rejects-extra-keys',
        path: ['metrics', 'latency'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes a dotted property from the same nested path', () => {
    const before = object({
      'metrics.latency': object({}),
      metrics: object({ latency: object({}) }),
    });
    const after = object({
      'metrics.latency': object({}, false),
      metrics: object({ latency: object({}, false) }),
    });
    expect(compareModelClosedObjectSchemas(before, after).diagnostics).toEqual([
      {
        code: 'newly-rejects-extra-keys',
        path: ['metrics', 'latency'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'newly-rejects-extra-keys',
        path: ['metrics.latency'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it.each([
    ['schema-valued additionalProperties', object({}, { type: 'string' })],
    ['$ref', { type: 'object', properties: {}, $ref: '#/$defs/x' }],
    ['composition', { type: 'object', properties: {}, anyOf: [] }],
    ['malformed child', object({ bad: { type: 'string', minLength: 1 } })],
  ])('returns inconclusive for %s', (_label, schema) => {
    expect(compareModelClosedObjectSchemas(schema, object({}))).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns inconclusive when a schema exceeds the traversal depth limit', () => {
    let schema: unknown = object({});
    for (let index = 0; index < 13; index++) schema = object({ child: schema });
    expect(compareModelClosedObjectSchemas(schema, schema)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
