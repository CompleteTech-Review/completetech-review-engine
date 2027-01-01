import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestConstNarrowing } from '../src/openapi-request-const-narrowing.js';

const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});

const operation = (schema: unknown, options?: { mediaType?: string; operationId?: string }) => ({
  ...(options?.operationId !== undefined ? { operationId: options.operationId } : {}),
  requestBody: {
    content: {
      [options?.mediaType ?? 'application/json']: { schema },
    },
  },
});

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });

const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestConstNarrowing(before, after);

describe('offline OpenAPI 3.1 request const narrowing', () => {
  it('detects primitive domains and finite enums newly restricted to a single scalar constant', () => {
    const before = doc({
      '/items': {
        post: operation(
          objectSchema(
            {
              mode: { type: 'string' },
              flag: { type: 'boolean' },
              tier: { enum: ['free', 'pro'] },
              count: { type: 'integer' },
              nullable: { type: ['string', 'null'] },
            },
            ['mode', 'tier'],
          ),
        ),
      },
    });
    const after = doc({
      '/items': {
        post: operation(
          objectSchema(
            {
              mode: { const: 'strict' },
              flag: { const: true },
              tier: { enum: ['pro'] },
              count: { const: 1 },
              nullable: { const: null },
            },
            ['mode', 'tier'],
          ),
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'request-property-const-narrowed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'count',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-narrowed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'flag',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-narrowed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'mode',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-narrowed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'nullable',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-narrowed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'tier',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats unchanged constants and equivalent singleton enums as no change', () => {
    const before = doc({
      '/items': {
        post: operation(
          objectSchema({
            unchanged: { const: 'v1' },
            constToEnum: { const: 'alpha' },
            enumToConst: { type: 'string', enum: ['beta'] },
            nullOnly: { type: 'null' },
            zero: { const: 0 },
          }),
        ),
      },
    });
    const after = doc({
      '/items': {
        post: operation(
          objectSchema({
            unchanged: { type: 'string', const: 'v1' },
            constToEnum: { enum: ['alpha'] },
            enumToConst: { const: 'beta' },
            nullOnly: { const: null },
            zero: { const: -0 },
          }),
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });
  });

  it('distinguishes changed constants and preserves JSON type distinctions (boolean vs string)', () => {
    const before = doc({
      '/items': {
        post: operation(
          objectSchema({
            version: { const: 'v1' },
            enabled: { const: true },
            code: { const: 1 },
            enumKind: { enum: [true, 'true'] },
          }),
        ),
      },
    });
    const after = doc({
      '/items': {
        post: operation(
          objectSchema({
            version: { const: 'v2' },
            enabled: { const: 'true' },
            code: { const: '1' },
            enumKind: { const: true },
          }),
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'request-property-const-changed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'code',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-changed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'enabled',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-narrowed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'enumKind',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'request-property-const-changed',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          property: 'version',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores a newly optional property when its value domain is unchanged', () => {
    const before = doc({
      '/items': {
        patch: operation(
          objectSchema(
            {
              status: { const: 'active' },
              label: { type: 'string' },
            },
            ['status', 'label'],
          ),
        ),
      },
    });
    const after = doc({
      '/items': {
        patch: operation(
          objectSchema(
            {
              status: { const: 'active' },
              label: { type: 'string' },
            },
            [],
          ),
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches two operations sharing an operationId independently by path, method and media type', () => {
    const before = doc({
      '/alpha': {
        post: operation(objectSchema({ kind: { type: 'string' } }), {
          operationId: 'sharedName',
          mediaType: 'application/json',
        }),
      },
      '/beta': {
        post: operation(objectSchema({ kind: { type: 'string' } }), {
          operationId: 'sharedName',
          mediaType: 'application/merge-patch+json',
        }),
      },
    });
    const after = doc({
      '/alpha': {
        post: operation(objectSchema({ kind: { const: 'a' } }), {
          operationId: 'sharedName',
          mediaType: 'application/json',
        }),
      },
      '/beta': {
        post: operation(objectSchema({ kind: { type: 'string' } }), {
          operationId: 'sharedName',
          mediaType: 'application/merge-patch+json',
        }),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'request-property-const-narrowed',
          path: '/alpha',
          method: 'post',
          mediaType: 'application/json',
          property: 'kind',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores non-JSON media types, removed properties and widened domains', () => {
    const before = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'text/plain': { schema: { type: 'string' } },
              'application/json': {
                schema: objectSchema({
                  removed: { type: 'string' },
                  widened: { const: 'only' },
                  stillEnum: { type: 'string' },
                }),
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'text/plain': { schema: { const: 'ignored' } },
              'application/json': {
                schema: objectSchema({
                  widened: { type: 'string' },
                  stillEnum: { enum: ['a', 'b'] },
                }),
              },
            },
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });
  });

  it('never echoes body samples or constant literals in diagnostics', () => {
    const secret = 'TOP_SECRET_SAMPLE_VALUE';
    const before = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                example: { token: secret },
                schema: objectSchema({ token: { type: 'string' } }),
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                example: { token: secret },
                schema: objectSchema({ token: { const: secret } }),
              },
            },
          },
        },
      },
    });

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('returns inconclusive for unsupported schemas, references, ambiguous intersections and non-3.1 specs', () => {
    const base = doc({ '/a': { post: operation(objectSchema({ x: { type: 'string' } })) } });

    for (const badDoc of [
      doc({ '/a': { post: operation(objectSchema({ x: { type: 'string' } })) } }, '3.0.3'),
      doc({ '/a': { post: operation({ $ref: '#/components/schemas/Body' }) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { $ref: '#/components/schemas/X' } })) } }),
      doc({
        '/a': {
          post: operation(objectSchema({ x: { allOf: [{ type: 'string' }, { const: 'a' }] } })),
        },
      }),
      doc({ '/a': { post: operation(objectSchema({ x: { const: 'a', enum: ['a'] } })) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { type: 'boolean', const: 'true' } })) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { type: 'integer', const: 1.5 } })) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { enum: [] } })) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { enum: ['a', 'a'] } })) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { const: { nested: true } } })) } }),
      doc({ '/a': { post: operation(objectSchema({ x: { type: 'object' } })) } }),
      doc({
        '/a': {
          post: operation(objectSchema({ x: { type: 'string', minLength: 1 } })),
        },
      }),
    ]) {
      expect(compare(base, badDoc)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('rejects malformed, cyclic and oversized inputs and does not mutate inputs', () => {
    const before = doc({ '/a': { post: operation(objectSchema({ x: { type: 'string' } })) } });
    const after = doc({ '/a': { post: operation(objectSchema({ x: { const: 'v1' } })) } });
    const snapshot = structuredClone(before);

    expect(compare(before, after)).toEqual(compare(before, after));
    expect(before).toEqual(snapshot);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    expect(() =>
      compare({ openapi: '3.1.0', paths: { '/a': { x: Number.NaN } } }, doc({})),
    ).toThrow('invalid or oversized input');

    const sparse: unknown[] = [];
    sparse[2] = 'gap';
    expect(() => compare({ openapi: '3.1.0', paths: sparse }, doc({}))).toThrow(
      'invalid or oversized input',
    );

    expect(() =>
      compare(
        doc({ '/a': { post: operation(objectSchema({ x: { const: 'a'.repeat(513) } })) } }),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
  });
});
