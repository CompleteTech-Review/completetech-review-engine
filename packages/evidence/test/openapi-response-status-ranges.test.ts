import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_STATUS_RANGES_VERSION,
  compareOpenApiSuccessResponseStatusRanges,
} from '../src/openapi-response-status-ranges.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const response = { description: 'Response' };
const compare = (before: unknown, after: unknown) =>
  compareOpenApiSuccessResponseStatusRanges(before, after);

describe('offline OpenAPI success response status ranges', () => {
  it('reports contiguous loss when a 2XX range is replaced by selected explicit responses', () => {
    expect(
      compare(
        doc({ '/items': { get: { responses: { '2XX': response } } } }),
        doc({
          '/items': { get: { responses: { '200': response, '201': response, '204': response } } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_RESPONSE_STATUS_RANGES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'lost-success-response-range',
          path: '/items',
          method: 'get',
          start: '202',
          end: '203',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'lost-success-response-range',
          path: '/items',
          method: 'get',
          start: '205',
          end: '299',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses default as coverage rescue and explicit responses as overrides', () => {
    const before = doc({
      '/items': { get: { responses: { '2XX': response } } },
    });
    const after = doc({
      '/items': {
        get: { responses: { default: response, '200': response, '201': response } },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
    expect(
      compare(
        doc({ '/items': { get: { responses: { default: response } } } }),
        doc({ '/items': { get: { responses: { '2XX': response } } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports gaps between explicit overrides of a class response', () => {
    const result = compare(
      doc({ '/items': { get: { responses: { '2XX': response } } } }),
      doc({
        '/items': {
          get: {
            responses: { '2XX': response, '200': response, '201': response, '203': response },
          },
        },
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports losses after a class is removed while preserving explicit coverage', () => {
    const result = compare(
      doc({ '/items': { get: { responses: { '2XX': response } } } }),
      doc({
        '/items': { get: { responses: { '200': response, '201': response, '203': response } } },
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'lost-success-response-range',
        path: '/items',
        method: 'get',
        start: '202',
        end: '202',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'lost-success-response-range',
        path: '/items',
        method: 'get',
        start: '204',
        end: '299',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores removed operations and reports only losses for retained operations', () => {
    expect(
      compare(
        doc({
          '/gone': { get: { responses: { '2XX': response } } },
          '/kept': { post: { responses: { '2XX': response } } },
        }),
        doc({ '/kept': { post: { responses: {} } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'lost-success-response-range',
        path: '/kept',
        method: 'post',
        start: '200',
        end: '299',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('is deterministic across reordered inputs', () => {
    const beforeA = doc({
      '/z': { post: { responses: { '2XX': response } } },
      '/a': { get: { responses: { '2XX': response } } },
    });
    const beforeB = doc({
      '/a': { get: { responses: { '2XX': response } } },
      '/z': { post: { responses: { '2XX': response } } },
    });
    const after = doc({ '/z': { post: { responses: {} } }, '/a': { get: { responses: {} } } });
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
  });

  it('rejects malformed and unsupported response status keys conservatively', () => {
    const valid = doc({ '/a': { get: { responses: { '200': response } } } });
    for (const key of ['2xx', '6XX', '600', ' 200', '20', 'x-custom']) {
      const candidate = doc({ '/a': { get: { responses: { [key]: response } } } });
      expect(compare(valid, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('keeps unchanged explicit and default coverage quiet', () => {
    const before = doc({ '/a': { get: { responses: { default: response, '200': response } } } });
    const after = doc({ '/a': { get: { responses: { default: response, '204': response } } } });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });
});
