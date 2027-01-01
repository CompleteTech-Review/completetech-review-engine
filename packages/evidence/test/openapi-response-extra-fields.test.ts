import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION,
  compareOpenApiResponseExtraFields,
} from '../src/openapi-response-extra-fields.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const response = (additionalProperties?: unknown) => ({
  description: 'OK',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        ...(additionalProperties === undefined ? {} : { additionalProperties }),
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExtraFields(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response extra fields', () => {
  it('reports explicit closed objects becoming open or default-open', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response(false),
            '201': response(false),
            '202': response(true),
            '204': response(),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response(true),
            '201': response(),
            '202': response(false),
            '204': response(false),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'relaxed-closed-response-object',
          path: '/items',
          method: 'get',
          status: '200',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'relaxed-closed-response-object',
          path: '/items',
          method: 'get',
          status: '201',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores removed operations, statuses, and JSON media entries', () => {
    const before = doc({
      '/items': {
        get: {
          responses: { '200': response(false), '201': response(false) },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': { description: 'OK', content: { 'text/plain': { schema: {} } } },
          },
        },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('makes ambiguous documents inconclusive, including schema-valued additionalProperties, refs, and composition', () => {
    const valid = doc({ '/items': { get: { responses: { '200': response(false) } } } });
    const unsupported = [
      doc({ '/items': { get: { responses: { '200': response({ type: 'string' }) } } } }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } },
              },
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: { 'application/json': { schema: { allOf: [] } } },
              },
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                content: {
                  'application/json': { schema: { type: 'object', additionalProperties: 1 } },
                },
              },
            },
          },
        },
      }),
    ];
    for (const candidate of unsupported) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('keeps response statuses separate and returns stable path and status order', () => {
    const before = doc({
      '/z': { get: { responses: { '201': response(false), '200': response(false) } } },
      '/a': { post: { responses: { '200': response(false) } } },
    });
    const after = doc({
      '/z': { get: { responses: { '200': response(), '201': response() } } },
      '/a': { post: { responses: { '200': response() } } },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/a', status: '200' },
      { path: '/z', status: '200' },
      { path: '/z', status: '201' },
    ]);
  });
});
