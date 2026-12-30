import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_BODY_DELTA_VERSION,
  compareOpenApiRequestBodies,
} from '../src/openapi-request-body-delta.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const body = (required?: unknown) => ({
  content: { 'application/json': { schema: { type: 'object' } } },
  ...(required === undefined ? {} : { required }),
});
const compare = (before: unknown, after: unknown) => compareOpenApiRequestBodies(before, after);

describe('offline OpenAPI request body delta', () => {
  it('reports a newly mandatory inline body when required is added or omitted before', () => {
    const cases = [
      [doc({ '/a': { get: {} } }), doc({ '/a': { get: { requestBody: body(true) } } })],
      [
        doc({ '/a': { get: { requestBody: body(false) } } }),
        doc({ '/a': { get: { requestBody: body(true) } } }),
      ],
    ];
    for (const [before, after] of cases) {
      expect(compare(before, after)).toEqual({
        validatorVersion: OPENAPI_REQUEST_BODY_DELTA_VERSION,
        status: 'complete',
        diagnostics: [
          {
            code: 'new-required-request-body',
            path: '/a',
            method: 'get',
            evidenceLevel: 'static_tool',
          },
        ],
      });
    }
  });

  it('matches simultaneous methods by exact path and method and ignores new operations', () => {
    const before = doc({ '/a': { get: {}, post: {} }, '/b': { put: {} } });
    const after = doc({
      '/a': { get: { requestBody: body(true) }, post: {}, patch: { requestBody: body(true) } },
      '/b': { put: { requestBody: body(true) } },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-required-request-body',
        path: '/a',
        method: 'get',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'new-required-request-body',
        path: '/b',
        method: 'put',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores optional additions, unchanged optional bodies, and loosening', () => {
    const before = doc({
      '/a': { get: { requestBody: body(true) }, post: { requestBody: body(false) } },
    });
    const after = doc({
      '/a': { get: { requestBody: body(false) }, post: { requestBody: body(false) }, put: {} },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('accepts inline request bodies and does not inspect payload schemas', () => {
    const before = doc({ '/a': { post: { requestBody: body(false) } } }, '3.1.0');
    const after = doc(
      { '/a': { post: { requestBody: { ...body(true), description: 'Payload' } } } },
      '3.1.0',
    );
    expect(compare(before, after).diagnostics).toHaveLength(1);
  });

  it('makes unresolved references, malformed flags and unsupported structures wholly inconclusive', () => {
    const base = doc({ '/a': { get: {} } });
    for (const candidate of [
      doc({ '/a': { get: { requestBody: { $ref: '#/components/requestBodies/X' } } } }),
      doc({ '/a': { get: { requestBody: { ...body('true') } } } }),
      doc({
        '/a': { get: { requestBody: { ...body(true), required: false, x_note: 'unsupported' } } },
      }),
      doc({ '/a': { get: { requestBody: { content: [] } } } }),
      doc({ '/a': { $ref: '#/paths/other' } }),
      doc({ '/a': { get: { requestBody: { content: {}, required: true }, security: [] } } }),
    ]) {
      expect(compare(base, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_BODY_DELTA_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds JSON, rejects cycles and never includes examples or payload data in diagnostics', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    const result = compare(
      doc({ '/a': { post: {} } }),
      doc({ '/a': { post: { requestBody: body(true) } } }),
    );
    expect(JSON.stringify(result)).not.toContain('schema');
    expect(JSON.stringify(result)).not.toContain('application/json');
  });

  it('is deterministic across input key order and does not mutate input', () => {
    const before = doc({ '/z': { post: {}, get: {} }, '/a': { get: {} } });
    const snapshot = structuredClone(before);
    const after = doc({
      '/z': { post: { requestBody: body(true) }, get: { requestBody: body(true) } },
    });
    expect(compare(before, after)).toEqual(
      compare(doc({ '/a': { get: {} }, '/z': { get: {}, post: {} } }), after),
    );
    expect(before).toEqual(snapshot);
  });
});
