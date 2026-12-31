import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_MEDIA_VERSION,
  compareOpenApiResponseHeaderMedia,
} from '../src/openapi-response-header-media.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const header = (mediaType?: string, schema?: unknown) => ({
  ...(mediaType ? { content: { [mediaType]: { schema: { type: 'string' } } } } : {}),
  ...(schema !== undefined ? { schema } : {}),
});
const response = (headers: Record<string, unknown>) => ({ description: 'OK', headers });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderMedia(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_HEADER_MEDIA_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response header media changes', () => {
  it('reports a JSON to plain-text switch on a retained header', () => {
    const before = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Body': header('application/json') }) } },
      },
    });
    const after = doc({
      '/items': { get: { responses: { '200': response({ 'X-Body': header('text/plain') }) } } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_MEDIA_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'lost-response-header-media-type',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-body',
          mediaType: 'application/json',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches header identities and media names case-insensitively and ignores Content-Type', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Body': header('Application/JSON'),
              'Content-Type': header('application/json'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'x-body': header('application/json'),
              'content-type': header('text/plain'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('validates ignored Content-Type declarations and detects duplicate identities', () => {
    const withHeaders = (headers: Record<string, unknown>) =>
      doc({ '/items': { get: { responses: { '200': response(headers) } } } });
    const valid = withHeaders({ 'Content-Type': header('application/json') });
    const invalid = [
      { 'Content-Type': header(), 'content-type': header() },
      { 'content-type': header(), 'Content-Type': header() },
      { 'Content-Type': { content: {} } },
      { 'Content-Type': { content: { 'application/json': {}, 'text/plain': {} } } },
      { 'Content-Type': { content: { '*/*': {} } } },
      { 'Content-Type': { content: { 'text/plain; charset=utf-8': {} } } },
      { 'Content-Type': { content: { 'application/json': { $ref: '#/media' } } } },
      { 'Content-Type': { content: { 'application/json': { 'x-extension': true } } } },
    ];
    for (const headers of invalid) {
      const candidate = withHeaders(headers);
      expect(compare(candidate, valid)).toEqual(inconclusive);
      expect(compare(valid, candidate)).toEqual(inconclusive);
    }
    expect(compare(withHeaders({ 'Content-Type': header() }), valid)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('compares only matching path, method, status and retained header identities', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Body': header('application/json'),
              'X-Schema': header(undefined, { type: 'string' }),
            }),
            '201': response({ 'X-Body': header('application/json') }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'x-body': header(undefined, { type: 'number' }),
              'x-schema': header(undefined, { type: 'integer' }),
            }),
            '201': response({ 'X-Body': header('application/json') }),
          },
        },
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [{ code: 'lost-response-header-media-type', status: '200', header: 'x-body' }],
    });
  });

  it('rejects simultaneous content and schema, multiple media entries, duplicate identities and references', () => {
    const valid = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Body': header('application/json') }) } },
      },
    });
    const bad = [
      doc({
        '/items': {
          get: {
            responses: {
              '200': response({
                'X-Body': { ...header('application/json'), schema: { type: 'string' } },
              }),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response({
                'X-Body': {
                  content: { 'application/json': {}, 'text/plain': {} },
                },
              }),
            },
          },
        },
      }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response({
                'X-Body': header('application/json'),
                'x-body': header('text/plain'),
              }),
            },
          },
        },
      }),
      doc({ '/items': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }),
      doc({
        '/items': {
          get: {
            responses: {
              '200': response({
                'X-Body': { $ref: '#/components/headers/Body' },
              }),
            },
          },
        },
      }),
    ];
    for (const candidate of bad) {
      expect(compare(candidate, valid)).toEqual(inconclusive);
      expect(compare(valid, candidate)).toEqual(inconclusive);
    }
  });

  it('returns deterministic findings and rejects bounded-input violations', () => {
    const before = doc({
      '/z': {
        post: {
          responses: {
            '200': response({
              'X-B': header('text/plain'),
              'X-A': header('application/json'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/z': {
        post: {
          responses: {
            '200': response({
              'X-B': header('application/xml'),
              'X-A': header('text/html'),
            }),
          },
        },
      },
    });
    expect(
      compare(before, after).diagnostics.map((item) =>
        item.code === 'inconclusive' ? item.code : item.header,
      ),
    ).toEqual(['x-a', 'x-b']);
    expect(() => compare({ value: 'x'.repeat(513) }, doc({}))).toThrow(
      'invalid or oversized input',
    );
  });
});
