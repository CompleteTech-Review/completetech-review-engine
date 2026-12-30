import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_REMOVALS_VERSION,
  compareOpenApiSuccessResponses,
} from '../src/openapi-response-removals.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const ok = (description = 'OK') => ({ description });
const compare = (before: unknown, after: unknown) => compareOpenApiSuccessResponses(before, after);

describe('offline OpenAPI success response removals', () => {
  it('returns complete with no diagnostics for stable and added success responses', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': ok(),
            '404': ok('Not Found'),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': ok('Updated description'),
            '201': ok('Created'),
            '204': ok('No Content'),
            '400': ok('Bad Request'),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports removal of one success response among several on a retained operation', () => {
    const before = doc({
      '/items': {
        post: {
          responses: {
            '200': ok(),
            '201': ok('Created'),
            '202': ok('Accepted'),
            '400': ok('Bad Request'),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          responses: {
            '200': ok(),
            '202': ok('Accepted'),
            '400': ok('Bad Request'),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-success-response',
          path: '/items',
          method: 'post',
          status: '201',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports removed success responses only on the affected method and path', () => {
    const before = doc({
      '/items': {
        get: { responses: { '200': ok(), '206': ok('Partial Content') } },
        post: { responses: { '201': ok('Created') } },
      },
    });
    const after = doc({
      '/items': {
        get: { responses: { '200': ok() } },
        post: { responses: { '201': ok('Created'), '202': ok('Accepted') } },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-success-response',
          path: '/items',
          method: 'get',
          status: '206',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not duplicate removed-operation findings or flag newly added operations', () => {
    const before = doc({
      '/removed': {
        delete: { responses: { '200': ok(), '204': ok('No Content') } },
      },
      '/kept': {
        get: { responses: { '200': ok() } },
      },
    });
    const after = doc({
      '/kept': {
        get: { responses: { '200': ok() } },
      },
      '/added': {
        post: { responses: { '201': ok('Created') } },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('supports OpenAPI 3.1 documents and ignores non-2xx removals', () => {
    const before = doc(
      {
        '/items': {
          get: { responses: { '200': ok(), '304': ok('Not Modified'), '404': ok('Not Found') } },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/items': {
          get: { responses: { '200': ok() } },
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('accepts inline response objects with content, headers and links', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              content: { 'application/json': { schema: { type: 'object' } } },
              headers: { 'X-Total-Count': { schema: { type: 'integer' } } },
              links: { next: { operationId: 'getItems' } },
            },
            '204': { description: 'Empty' },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': { description: 'OK' },
          },
        },
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-success-response',
          path: '/items',
          method: 'get',
          status: '204',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('is deterministic across reordered paths, methods and status codes and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: { responses: { '202': ok(), '201': ok() } },
        get: { responses: { '204': ok(), '200': ok() } },
      },
      '/a': {
        get: { responses: { '206': ok(), '200': ok() } },
      },
    });
    const beforeB = doc({
      '/a': {
        get: { responses: { '200': ok(), '206': ok() } },
      },
      '/z': {
        get: { responses: { '200': ok(), '204': ok() } },
        post: { responses: { '201': ok(), '202': ok() } },
      },
    });
    const after = doc({
      '/a': { get: { responses: {} } },
      '/z': { get: { responses: {} }, post: { responses: {} } },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics).toEqual([
      {
        code: 'removed-success-response',
        path: '/a',
        method: 'get',
        status: '200',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-success-response',
        path: '/a',
        method: 'get',
        status: '206',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-success-response',
        path: '/z',
        method: 'get',
        status: '200',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-success-response',
        path: '/z',
        method: 'get',
        status: '204',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-success-response',
        path: '/z',
        method: 'post',
        status: '201',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-success-response',
        path: '/z',
        method: 'post',
        status: '202',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(beforeA).toEqual(snapshot);
  });

  it('marks default responses, range declarations, references and ambiguous shapes inconclusive', () => {
    const valid = doc({ '/a': { get: { responses: { '200': ok() } } } });
    const inconclusiveCases = [
      doc({ '/a': { get: { responses: { default: ok() } } } }),
      doc({ '/a': { get: { responses: { '200': ok(), default: ok('Fallback') } } } }),
      doc({ '/a': { get: { responses: { '2XX': ok() } } } }),
      doc({ '/a': { get: { responses: { '2xx': ok() } } } }),
      doc({ '/a': { get: { responses: { '4XX': ok() } } } }),
      doc({ '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }),
      doc({ '/a': { get: { responses: { $ref: '#/components/responses/All' } } } }),
      doc({ '/a': { $ref: '#/paths/other' } }),
      doc({ '/a': { get: {} } }),
      doc({ '/a': { get: { responses: null } } }),
      doc({ '/a': { get: { responses: [] } } }),
      doc({ '/a': { get: { responses: { '200': null } } } }),
      doc({ '/a': { get: { responses: { '200': 'OK' } } } }),
      doc({ '/a': { get: { responses: { '200': { description: 123 } } } } }),
      doc({ '/a': { get: { responses: { '200': { description: 'OK', 'x-custom': true } } } } }),
      doc({ '/a': { get: { responses: { 'x-ext': ok() } } } }),
      doc({ '/a': { get: { responses: { ' 200': ok() } } } }),
      doc({ '/a': { get: { responses: { '600': ok() } } } }),
      doc({ '/a': { get: { responses: { '200': ok() }, requestBody: {} } } }),
      { openapi: '2.0', paths: {} },
    ];
    for (const candidate of inconclusiveCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_REMOVALS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds input, rejects cycles and non-JSON graphs, and never echoes sensitive data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
    expect(
      JSON.stringify(
        compare(doc({ '/a': { get: { responses: { '200': ok() } } } }), {
          openapi: '3.0.3',
          paths: {},
          secret: 'sensitive data',
        }),
      ),
    ).not.toContain('sensitive data');
  });
});
