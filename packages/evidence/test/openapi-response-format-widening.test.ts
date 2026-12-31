import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
  compareOpenApiResponseFormatWidening,
} from '../src/openapi-response-format-widening.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const response = (properties: Record<string, unknown>, mediaType = 'application/json') => ({
  description: 'OK',
  content: {
    [mediaType]: {
      schema: { type: 'object', properties },
    },
  },
});
const operation = (responses: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  responses,
  ...extra,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseFormatWidening(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response format widening', () => {
  it('reports removed date-time format on a retained string property', () => {
    const result = compare(
      doc({
        '/events': {
          get: operation({
            '200': response({ createdAt: { type: 'string', format: 'date-time' } }),
          }),
        },
      }),
      doc({
        '/events': {
          get: operation({
            '200': response({ createdAt: { type: 'string' } }),
          }),
        },
      }),
    );

    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-property-format',
          path: '/events',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'createdAt',
          beforeFormat: 'date-time',
          afterFormat: null,
          note: 'Format annotation removed; clients that validate formats may accept wider string values, though not every client enforces format annotations.',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports replaced UUID format with old and new declarations', () => {
    const result = compare(
      doc({
        '/users/{id}': {
          get: operation({
            '200': response({ id: { type: 'string', format: 'uuid' } }),
          }),
        },
      }),
      doc({
        '/users/{id}': {
          get: operation({
            '200': response({ id: { type: 'string', format: 'uri' } }),
          }),
        },
      }),
    );

    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'replaced-response-property-format',
          path: '/users/{id}',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          property: 'id',
          beforeFormat: 'uuid',
          afterFormat: 'uri',
          note: 'Format annotation replaced; clients that validate formats may reject or reinterpret values, though not every client enforces format annotations.',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged formats with reordered keys and stays deterministic', () => {
    const before1 = doc({
      '/z': {
        post: operation({
          '201': response({
            z: { type: 'string', format: 'uuid' },
            a: { type: 'string', format: 'email' },
          }),
        }),
      },
      '/a': {
        get: operation({
          '200': response({ x: { type: 'string', format: 'date-time' } }),
        }),
      },
    });
    const before2 = doc({
      '/a': {
        get: operation({
          '200': response({ x: { format: 'date-time', type: 'string' } }),
        }),
      },
      '/z': {
        post: operation({
          '201': response({
            a: { format: 'email', type: 'string' },
            z: { format: 'uuid', type: 'string' },
          }),
        }),
      },
    });

    expect(compare(before1, before2)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const after = doc({
      '/z': {
        post: operation({
          '201': response({
            z: { type: 'string' },
            a: { type: 'string', format: 'uri' },
          }),
        }),
      },
      '/a': {
        get: operation({
          '200': response({ x: { type: 'string', format: 'date' } }),
        }),
      },
    });
    expect(compare(before1, after)).toEqual(compare(before2, after));
    expect(
      compare(before1, after).diagnostics.map((d) => ('property' in d ? d.property : '')),
    ).toEqual(['x', 'a', 'z']);
  });

  it('ignores a request-only change when responses are unchanged', () => {
    const before = doc({
      '/items': {
        post: operation(
          { '200': response({ id: { type: 'string', format: 'uuid' } }) },
          {
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { startedAt: { type: 'string', format: 'date-time' } },
                  },
                },
              },
            },
          },
        ),
      },
    });
    const after = doc({
      '/items': {
        post: operation(
          { '200': response({ id: { type: 'string', format: 'uuid' } }) },
          {
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { startedAt: { type: 'string' } },
                  },
                },
              },
            },
          },
        ),
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_FORMAT_WIDENING_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches explicit 2xx success statuses and ignores differing or non-success statuses', () => {
    const before = doc({
      '/items': {
        get: operation({
          '200': response({ createdAt: { type: 'string', format: 'date-time' } }),
          '201': response({ id: { type: 'string', format: 'uuid' } }),
          '404': response({ requestId: { type: 'string', format: 'uuid' } }),
        }),
      },
    });
    const after = doc({
      '/items': {
        get: operation({
          '200': response({ createdAt: { type: 'string' } }),
          '202': response({ id: { type: 'string' } }),
          '404': response({ requestId: { type: 'string' } }),
        }),
      },
    });

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'removed-response-property-format',
        status: '200',
        property: 'createdAt',
        beforeFormat: 'date-time',
        afterFormat: null,
      },
    ]);
  });

  it('ignores non-string properties, added formats and case-equivalent JSON media types', () => {
    const before = doc({
      '/items': {
        get: operation({
          '200': response(
            {
              count: { type: 'integer' },
              code: { type: 'string' },
              id: { type: 'string', format: 'uuid' },
            },
            'Application/JSON',
          ),
        }),
      },
    });
    const after = doc({
      '/items': {
        get: operation({
          '200': response(
            {
              count: { type: 'integer' },
              code: { type: 'string', format: 'uuid' },
              id: { type: 'string' },
            },
            'application/json',
          ),
        }),
      },
    });

    expect(compare(before, after).diagnostics).toMatchObject([
      {
        code: 'removed-response-property-format',
        status: '200',
        mediaType: 'application/json',
        property: 'id',
        beforeFormat: 'uuid',
        afterFormat: null,
      },
    ]);
  });

  it('is inconclusive for references, composition, missing types and type arrays', () => {
    const valid = doc({
      '/x': { get: operation({ '200': response({ value: { type: 'string' } }) }) },
    });
    for (const property of [
      { $ref: '#/components/schemas/X' },
      { allOf: [] },
      { oneOf: [] },
      { anyOf: [] },
      { not: {} },
      { type: 'array' },
      { type: 'object' },
      {},
      { type: ['string', 'null'] },
    ]) {
      const candidate = doc({
        '/x': { get: operation({ '200': response({ value: property }) }) },
      });
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }

    const refSchema = doc({
      '/x': {
        get: operation({
          '200': {
            content: { 'application/json': { schema: { $ref: '#/components/schemas/X' } } },
          },
        }),
      },
    });
    expect(compare(valid, refSchema)).toEqual(inconclusive);
    expect(
      compare(
        doc(
          { '/x': { get: operation({ '200': response({ value: { type: ['string'] } }) }) } },
          '3.1.0',
        ),
        doc(
          { '/x': { get: operation({ '200': response({ value: { type: ['string'] } }) }) } },
          '3.1.0',
        ),
      ),
    ).toEqual(inconclusive);
  });

  it('is inconclusive for malformed or incomplete OpenAPI inputs', () => {
    const valid = doc({
      '/x': { get: operation({ '200': response({ value: { type: 'string', format: 'uuid' } }) }) },
    });
    for (const bad of [
      {},
      { openapi: '2.0', paths: {} },
      { openapi: '3.0.3' },
      doc({ '/x': { get: {} } }),
      doc({ '/x': { get: operation({ '2xx': response({ value: { type: 'string' } }) }) } }),
      doc({ '/x': { get: operation({ '200': { content: { 'application/json': {} } } }) } }),
      doc({
        '/x': { get: operation({ '200': response({ value: { type: 'string', format: '' } }) }) },
      }),
      doc({
        '/x': { get: operation({ '200': response({ value: { type: 'string', format: 123 } }) }) },
      }),
      doc({
        '/x': {
          get: operation({
            '200': {
              content: {
                'application/json': { schema: { type: 'object', properties: {} } },
                'Application/JSON': { schema: { type: 'object', properties: {} } },
              },
            },
          }),
        },
      }),
    ]) {
      expect(compare(valid, bad)).toEqual(inconclusive);
    }
  });

  it('throws on invalid, cyclic or oversized inputs', () => {
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.self = cyclic;
    const valid = doc({});
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() => compare({ openapi: '3.0.3', paths: {}, extra: Number.NaN }, valid)).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compare({ openapi: '3.0.3', paths: {}, info: { title: 'a'.repeat(513) } }, valid),
    ).toThrow('invalid or oversized input');
    expect(() => compare(new Date(), valid)).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        valid,
        doc({
          '/x': {
            get: operation({
              '200': response({ value: { oneOf: [{ type: 'string' }] } }),
            }),
          },
        }),
      ),
    ).toThrow('invalid or oversized input');
  });
});
