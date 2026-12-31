import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
  compareOpenApiResponseConditionalFields,
} from '../src/openapi-response-conditional-fields.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const jsonResponse = (schema: unknown, mediaType = 'application/json') => ({
  description: 'OK',
  content: { [mediaType]: { schema } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseConditionalFields(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI conditional response fields', () => {
  it('reports fields lost only for a specific discriminator tag while preserving identity', () => {
    const before = doc({
      '/payments': {
        post: {
          responses: {
            '200': jsonResponse(
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['card', 'ach'] },
                  last4: { type: 'string' },
                  routing: { type: 'string' },
                },
                required: ['kind'],
                allOf: [
                  {
                    if: { properties: { kind: { const: 'card' } } },
                    then: { required: ['last4'] },
                  },
                  {
                    if: { properties: { kind: { const: 'ach' } }, required: ['kind'] },
                    then: { required: ['routing'] },
                  },
                ],
              },
              'application/problem+json',
            ),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        post: {
          responses: {
            '200': jsonResponse(
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['card', 'ach'] },
                  last4: { type: 'string' },
                  routing: { type: 'string' },
                },
                required: ['kind'],
                allOf: [
                  {
                    if: { properties: { kind: { const: 'ach' } } },
                    then: { required: ['routing'] },
                  },
                ],
              },
              'APPLICATION/PROBLEM+JSON',
            ),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'lost-conditional-response-field',
          path: '/payments',
          method: 'post',
          status: '200',
          mediaType: 'application/problem+json',
          discriminator: 'kind',
          tag: 'card',
          field: 'last4',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('produces no loss when a conditional field moves to unconditional required', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['a', 'b'] },
                token: { type: 'string' },
              },
              required: ['kind'],
              if: { properties: { kind: { const: 'a' } } },
              then: { required: ['token'] },
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['a', 'b'] },
                token: { type: 'string' },
              },
              required: ['kind', 'token'],
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('detects guarantee changes when a clause condition changes', () => {
    const before = doc({
      '/events': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['created', 'updated'] },
                actorId: { type: 'string' },
              },
              required: ['type'],
              if: { properties: { type: { const: 'created' } } },
              then: { required: ['actorId'] },
            }),
          },
        },
      },
    });
    const after = doc({
      '/events': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['created', 'updated'] },
                actorId: { type: 'string' },
              },
              required: ['type'],
              if: { properties: { type: { const: 'updated' } } },
              then: { required: ['actorId'] },
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'lost-conditional-response-field',
          path: '/events',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminator: 'type',
          tag: 'created',
          field: 'actorId',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('unions multiple matching clauses for the same tag', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                channel: { type: 'string', enum: ['web', 'mobile', 'pos'] },
                sessionId: { type: 'string' },
                ipAddress: { type: 'string' },
                receiptId: { type: 'string' },
              },
              required: ['channel'],
              allOf: [
                {
                  if: { properties: { channel: { enum: ['web', 'mobile'] } } },
                  then: { required: ['sessionId'] },
                },
                {
                  if: { properties: { channel: { const: 'web' } } },
                  then: { required: ['ipAddress'] },
                },
                {
                  if: { properties: { channel: { const: 'pos' } } },
                  then: { required: ['receiptId'] },
                },
              ],
            }),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                channel: { type: 'string', enum: ['web', 'mobile', 'pos'] },
                sessionId: { type: 'string' },
                ipAddress: { type: 'string' },
                receiptId: { type: 'string' },
              },
              required: ['channel'],
              allOf: [
                {
                  if: { properties: { channel: { const: 'web' } } },
                  then: { required: ['sessionId'] },
                },
                {
                  if: { properties: { channel: { const: 'pos' } } },
                  then: { required: ['receiptId'] },
                },
              ],
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'lost-conditional-response-field',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminator: 'channel',
          tag: 'mobile',
          field: 'sessionId',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'lost-conditional-response-field',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminator: 'channel',
          tag: 'web',
          field: 'ipAddress',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unrelated response statuses and compares only shared statuses', () => {
    const before = doc({
      '/jobs': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                state: { type: 'string', enum: ['done', 'failed'] },
                result: { type: 'string' },
              },
              required: ['state'],
              if: { properties: { state: { const: 'done' } } },
              then: { required: ['result'] },
            }),
            '400': jsonResponse({ $ref: '#/components/schemas/Error' }),
            '500': { description: 'Server error' },
          },
        },
      },
    });
    const after = doc({
      '/jobs': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                state: { type: 'string', enum: ['done', 'failed'] },
                result: { type: 'string' },
              },
              required: ['state', 'result'],
            }),
            '404': jsonResponse({ $ref: '#/components/schemas/NotFound' }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('ignores tags dropped from the discriminator domain and reports only shared tags', () => {
    const before = doc({
      '/invoices': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['legacy', 'standard'] },
                legacyRef: { type: 'string' },
                total: { type: 'string' },
              },
              required: ['kind'],
              allOf: [
                {
                  if: { properties: { kind: { const: 'legacy' } } },
                  then: { required: ['legacyRef'] },
                },
                {
                  if: { properties: { kind: { const: 'standard' } } },
                  then: { required: ['total'] },
                },
              ],
            }),
          },
        },
      },
    });
    const after = doc({
      '/invoices': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['standard'] },
                total: { type: 'string' },
              },
              required: ['kind'],
              allOf: [
                {
                  if: { properties: { kind: { const: 'standard' } } },
                  then: { required: ['total'] },
                },
              ],
            }),
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for unsupported conditions, OpenAPI 3.0, and incomplete inputs', () => {
    const valid = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['x', 'y'] },
                value: { type: 'string' },
              },
              required: ['kind'],
              if: { properties: { kind: { const: 'x' } } },
              then: { required: ['value'] },
            }),
          },
        },
      },
    });
    const unsupportedCases = [
      doc(
        {
          '/a': {
            get: {
              responses: {
                '200': jsonResponse({
                  type: 'object',
                  properties: { kind: { type: 'string', enum: ['x'] } },
                  required: ['kind'],
                }),
              },
            },
          },
        },
        '3.0.3',
      ),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['x', 'y'] },
                  value: { type: 'string' },
                },
                required: ['kind'],
                if: { properties: { kind: { const: 'x' } } },
                then: { required: ['value'] },
                else: { required: ['kind'] },
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['x', 'y'] },
                  value: { type: 'string' },
                },
                if: { properties: { kind: { const: 'x' } } },
                then: { required: ['value'] },
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['x', 'y'] },
                  other: { type: 'string', enum: ['m'] },
                  value: { type: 'string' },
                },
                required: ['kind'],
                allOf: [
                  {
                    if: { properties: { kind: { const: 'x' } } },
                    then: { required: ['value'] },
                  },
                  {
                    if: { properties: { other: { const: 'm' } } },
                    then: { required: ['value'] },
                  },
                ],
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['x', 'y'] },
                  value: { type: 'string' },
                },
                required: ['kind'],
                if: { properties: { kind: { const: 'z' } } },
                then: { required: ['value'] },
              }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': { description: 'OK', content: { 'application/json': {} } },
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({ $ref: '#/components/schemas/A' }),
            },
          },
        },
      }),
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse({
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['x', 'y'] },
                  value: { type: 'string' },
                },
                required: ['kind'],
                if: { not: { properties: { kind: { const: 'y' } } } },
                then: { required: ['value'] },
              }),
            },
          },
        },
      }),
    ];

    for (const candidate of unsupportedCases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
    }
  });

  it('rejects cyclic and oversized graphs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    let deep: unknown = 'leaf';
    for (let i = 0; i < 22; i++) deep = { nested: deep };
    expect(() => compare(deep, doc({}))).toThrow('invalid or oversized input');
  });

  it('makes duplicate case-insensitive JSON media types inconclusive', () => {
    const single = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse({
              type: 'object',
              properties: { kind: { type: 'string', enum: ['x'] } },
              required: ['kind'],
            }),
          },
        },
      },
    });
    const duplicate = doc({
      '/a': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { kind: { type: 'string', enum: ['x'] } },
                    required: ['kind'],
                  },
                },
                'APPLICATION/JSON': {
                  schema: {
                    type: 'object',
                    properties: { kind: { type: 'string', enum: ['x'] } },
                    required: ['kind'],
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(single, duplicate)).toEqual(inconclusive);
    expect(compare(duplicate, single)).toEqual(inconclusive);
  });
});
