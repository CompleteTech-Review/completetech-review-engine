import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
  compareOpenApiRequestExampleRequired,
} from '../src/openapi-request-example-required.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });

const jsonRequest = (
  schema: Record<string, unknown>,
  examples?: Record<string, unknown>,
  mediaType = 'application/json',
) => ({
  content: {
    [mediaType]: {
      schema,
      ...(examples !== undefined ? { examples } : {}),
    },
  },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestExampleRequired(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example required properties', () => {
  it('returns complete with no diagnostics for an unchanged valid example', () => {
    const spec = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['orderId', 'amount'],
              properties: {
                orderId: { type: 'string' },
                amount: { type: 'number' },
              },
            },
            {
              valid: {
                summary: 'Valid order',
                value: { orderId: 'ord-1', amount: 42 },
              },
            },
          ),
        },
      },
    });

    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('supports OpenAPI 3.1.x documents with the same semantics', () => {
    const before = doc(
      {
        '/orders': {
          post: {
            requestBody: jsonRequest(
              { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
              { sample: { value: { id: 'secret-before-value' } } },
            ),
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/orders': {
          post: {
            requestBody: jsonRequest(
              {
                type: 'object',
                required: ['id', 'currency'],
                properties: { id: { type: 'string' }, currency: { type: 'string' } },
              },
              { sample: { value: { id: 'secret-after-value' } } },
            ),
          },
        },
      },
      '3.1.0',
    );

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'request-example-missing-newly-required-property',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'sample',
          property: 'currency',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret-before-value');
    expect(JSON.stringify(result)).not.toContain('secret-after-value');
  });

  it('separates a newly required property from one dropped by the example', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['orderId'],
              properties: {
                orderId: { type: 'string' },
                currency: { type: 'string' },
              },
            },
            {
              create: {
                summary: 'do-not-echo-summary',
                description: 'do-not-echo-description',
                value: { orderId: 'sensitive-order-id' },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['orderId', 'currency'],
              properties: {
                orderId: { type: 'string' },
                currency: { type: 'string' },
              },
            },
            {
              create: {
                summary: 'do-not-echo-summary',
                description: 'do-not-echo-description',
                value: {},
              },
            },
          ),
        },
      },
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'request-example-missing-newly-required-property',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'create',
          property: 'currency',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-example-dropped-required-property',
          path: '/orders',
          method: 'post',
          mediaType: 'application/json',
          exampleName: 'create',
          property: 'orderId',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sensitive-order-id');
    expect(serialized).not.toContain('do-not-echo-summary');
    expect(serialized).not.toContain('do-not-echo-description');
  });

  it('ignores pre-existing omissions of already required properties', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['orderId', 'amount'],
              properties: { orderId: { type: 'string' }, amount: { type: 'number' } },
            },
            { sample: { value: { orderId: 'ord-1' } } },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['orderId', 'amount', 'currency'],
              properties: {
                orderId: { type: 'string' },
                amount: { type: 'number' },
                currency: { type: 'string' },
              },
            },
            { sample: { value: { orderId: 'ord-1' } } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-example-missing-newly-required-property',
        path: '/orders',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'currency',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats explicit null as present', () => {
    const before = doc({
      '/orders': {
        patch: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['note', 'orderId'],
              properties: {
                note: { type: 'string' },
                orderId: { type: 'string' },
              },
            },
            {
              clearNote: { value: { note: null, orderId: 'ord-1' } },
              keepNote: { value: { note: 'hello', orderId: 'ord-1' } },
            },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        patch: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['note', 'orderId', 'reason'],
              properties: {
                note: { type: 'string' },
                orderId: { type: 'string' },
                reason: { type: 'string' },
              },
            },
            {
              clearNote: { value: { orderId: 'ord-1', reason: null } },
              keepNote: { value: { note: null, orderId: 'ord-1', reason: null } },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-example-dropped-required-property',
        path: '/orders',
        method: 'patch',
        mediaType: 'application/json',
        exampleName: 'clearNote',
        property: 'note',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports multiple missing keys in deterministic code-unit order', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['z', 'b'],
              properties: {
                a: { type: 'string' },
                b: { type: 'string' },
                m: { type: 'string' },
                z: { type: 'string' },
              },
            },
            { ex: { value: { b: '1', z: '2' } } },
          ),
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['z', 'b', 'a', 'm'],
              properties: {
                a: { type: 'string' },
                b: { type: 'string' },
                m: { type: 'string' },
                z: { type: 'string' },
              },
            },
            { ex: { value: {} } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-example-missing-newly-required-property',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'ex',
        property: 'a',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-dropped-required-property',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'ex',
        property: 'b',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-missing-newly-required-property',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'ex',
        property: 'm',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-dropped-required-property',
        path: '/items',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'ex',
        property: 'z',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches same example labels independently across operations and media types', () => {
    const before = doc({
      '/users': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: { email: { type: 'string' } },
                },
                examples: { default: { value: { email: 'a@example.com' } } },
              },
              'Application/Merge-Patch+JSON': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string' } },
                },
                examples: { default: { value: { name: 'Ada' } } },
              },
            },
          },
        },
        put: {
          requestBody: jsonRequest(
            { type: 'object', required: ['email'], properties: { email: { type: 'string' } } },
            { default: { value: { email: 'b@example.com' } } },
          ),
        },
      },
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['sku'], properties: { sku: { type: 'string' } } },
            { default: { value: { sku: 'sku-1' } } },
          ),
        },
      },
    });
    const after = doc({
      '/users': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email'],
                  properties: { email: { type: 'string' } },
                },
                examples: { default: { value: { email: 'a@example.com' } } },
              },
              'application/merge-patch+json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string' } },
                },
                examples: { default: { value: {} } },
              },
            },
          },
        },
        put: {
          requestBody: jsonRequest(
            { type: 'object', required: ['email'], properties: { email: { type: 'string' } } },
            { default: { value: {} } },
          ),
        },
      },
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['sku'], properties: { sku: { type: 'string' } } },
            { default: { value: { sku: 'sku-1' } } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-example-dropped-required-property',
        path: '/users',
        method: 'post',
        mediaType: 'application/merge-patch+json',
        exampleName: 'default',
        property: 'name',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-dropped-required-property',
        path: '/users',
        method: 'put',
        mediaType: 'application/json',
        exampleName: 'default',
        property: 'email',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles empty objects without treating inherited prototype keys as present', () => {
    const before = doc({
      '/proto': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              properties: { toString: { type: 'string' }, hasOwnProperty: { type: 'string' } },
            },
            { empty: { value: {} } },
          ),
        },
      },
    });
    const after = doc({
      '/proto': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: ['toString', 'hasOwnProperty'],
              properties: { toString: { type: 'string' }, hasOwnProperty: { type: 'string' } },
            },
            { empty: { value: {} } },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-example-missing-newly-required-property',
        path: '/proto',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'empty',
        property: 'hasOwnProperty',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-missing-newly-required-property',
        path: '/proto',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'empty',
        property: 'toString',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('respects readOnly exclusions and detects property direction changes', () => {
    const before = doc({
      '/records': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: [
                'id',
                'serverTimestamp',
                'becameReadOnly',
                'password',
                'flippedToWritable',
              ],
              properties: {
                id: { type: 'string', readOnly: true },
                serverTimestamp: { type: 'string', readOnly: true },
                becameReadOnly: { type: 'string', readOnly: false },
                password: { type: 'string', writeOnly: true },
                flippedToWritable: { type: 'string', readOnly: true },
              },
            },
            {
              sample: {
                value: { becameReadOnly: 'old', password: 'secret-value' },
              },
            },
          ),
        },
      },
    });
    const after = doc({
      '/records': {
        post: {
          requestBody: jsonRequest(
            {
              type: 'object',
              required: [
                'id',
                'serverTimestamp',
                'becameReadOnly',
                'password',
                'flippedToWritable',
              ],
              properties: {
                id: { type: 'string', readOnly: true },
                serverTimestamp: { type: 'string', readOnly: false },
                becameReadOnly: { type: 'string', readOnly: true },
                password: { type: 'string', writeOnly: true },
                flippedToWritable: { type: 'string', writeOnly: true },
              },
            },
            {
              sample: { value: {} },
            },
          ),
        },
      },
    });

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'request-example-missing-newly-required-property',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'flippedToWritable',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-dropped-required-property',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'password',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'request-example-missing-newly-required-property',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        exampleName: 'sample',
        property: 'serverTimestamp',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores non-JSON media types, added/removed operations and removed examples', () => {
    const before = doc({
      '/removed': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
            { ex: { value: { a: '1' } } },
          ),
        },
      },
      '/kept': {
        post: {
          requestBody: {
            content: {
              'text/plain': {
                schema: { type: 'string' },
                examples: { ex: { value: 'hello' } },
              },
              'application/json': {
                schema: { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
                examples: { oldEx: { value: { a: '1' } } },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/added': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
            { ex: { value: {} } },
          ),
        },
      },
      '/kept': {
        post: {
          requestBody: {
            content: {
              'text/plain': {
                schema: { type: 'string' },
                examples: { ex: { value: 'world' } },
              },
              'application/json': {
                schema: { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
                examples: { newEx: { value: {} } },
              },
            },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it.each([
    ['allOf on schema', { type: 'object', allOf: [{ required: ['a'] }] }],
    ['oneOf on schema', { type: 'object', oneOf: [{ type: 'object' }] }],
    ['anyOf on schema', { type: 'object', anyOf: [{ type: 'object' }] }],
    ['not on schema', { type: 'object', not: { required: ['a'] } }],
    ['$ref on schema', { $ref: '#/components/schemas/Order' }],
    [
      'allOf on property',
      { type: 'object', required: ['a'], properties: { a: { allOf: [{ type: 'string' }] } } },
    ],
    [
      '$ref on property',
      { type: 'object', required: ['a'], properties: { a: { $ref: '#/components/schemas/Id' } } },
    ],
    [
      'dependentRequired on schema',
      { type: 'object', dependentRequired: { a: ['b'] }, properties: {} },
    ],
    ['non-object schema type', { type: ['object', 'null'], properties: { a: { type: 'string' } } }],
    [
      'duplicate required entries',
      { type: 'object', required: ['a', 'a'], properties: { a: { type: 'string' } } },
    ],
    [
      'non-boolean readOnly',
      { type: 'object', required: ['a'], properties: { a: { type: 'string', readOnly: 'true' } } },
    ],
  ])('returns inconclusive for composed, referenced or invalid schema: %s', (_label, schema) => {
    const spec = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(schema, { ex: { value: {} } }),
        },
      },
    });

    expect(compare(spec, spec)).toEqual(inconclusive);
  });

  it.each([
    ['$ref example', { refEx: { $ref: '#/components/examples/Sample' } }],
    ['externalValue example', { extEx: { externalValue: 'https://example.invalid/sample.json' } }],
    ['inline example missing value', { emptyEx: { summary: 'No value' } }],
    ['non-object example value', { arrEx: { value: ['not', 'an', 'object'] } }],
    ['null example value', { nullEx: { value: null } }],
  ])('returns inconclusive for unresolved or ambiguous example: %s', (_label, examples) => {
    const spec = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
            examples,
          ),
        },
      },
    });

    expect(compare(spec, spec)).toEqual(inconclusive);
  });

  it('returns inconclusive for duplicate media type casing and mixed example/examples', () => {
    const dupCase = doc({
      '/orders': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: {} },
                examples: { a: { value: {} } },
              },
              'Application/JSON': {
                schema: { type: 'object', properties: {} },
                examples: { a: { value: {} } },
              },
            },
          },
        },
      },
    });
    expect(compare(dupCase, dupCase)).toEqual(inconclusive);

    const mixedExamples = doc({
      '/orders': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: {} },
                example: {},
                examples: { a: { value: {} } },
              },
            },
          },
        },
      },
    });
    expect(compare(mixedExamples, mixedExamples)).toEqual(inconclusive);
  });

  it('throws invalid or oversized input for cyclic, deep, oversized or non-JSON inputs', () => {
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.info = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const longString = 'x'.repeat(513);
    expect(() =>
      compare(doc({}, '3.0.3'), { openapi: '3.0.3', info: { title: longString }, paths: {} }),
    ).toThrow('invalid or oversized input');

    const sparse: unknown[] = [];
    sparse[2] = 3;
    expect(() => compare({ openapi: '3.0.3', info: { arr: sparse }, paths: {} }, doc({}))).toThrow(
      'invalid or oversized input',
    );

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 18; i += 1) deep = { next: deep };
    expect(() => compare({ openapi: '3.0.3', info: deep, paths: {} }, doc({}))).toThrow(
      'invalid or oversized input',
    );

    expect(() =>
      compare({ openapi: '3.0.3', info: { n: Number.NaN }, paths: {} }, doc({})),
    ).toThrow('invalid or oversized input');
  });

  it('does not mutate inputs', () => {
    const before = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
            { ex: { value: { a: '1' } } },
          ),
        },
      },
    });
    const after = doc({
      '/orders': {
        post: {
          requestBody: jsonRequest(
            { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
            { ex: { value: {} } },
          ),
        },
      },
    });
    const beforeSnapshot = structuredClone(before);
    const afterSnapshot = structuredClone(after);

    compare(before, after);

    expect(before).toEqual(beforeSnapshot);
    expect(after).toEqual(afterSnapshot);
  });
});
