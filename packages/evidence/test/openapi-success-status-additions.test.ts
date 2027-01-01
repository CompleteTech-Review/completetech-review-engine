import { describe, expect, it } from 'vitest';
import {
  OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION,
  compareOpenApiSuccessStatusAdditions,
} from '../src/openapi-success-status-additions.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const response = (description = 'OK') => ({ description });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiSuccessStatusAdditions(before, after);

describe('offline OpenAPI success status additions', () => {
  it('reports a newly explicit 202 beside a retained 200', () => {
    expect(
      compare(
        doc({ '/items': { post: { responses: { '200': response() } } } }),
        doc({
          '/items': { post: { responses: { '200': response(), '202': response('Accepted') } } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'added-success-response',
          path: '/items',
          method: 'post',
          status: '202',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unrelated error additions and newly added operations', () => {
    expect(
      compare(
        doc({ '/items': { get: { responses: { '200': response() } } } }),
        doc({
          '/items': { get: { responses: { '200': response(), '404': response('Missing') } } },
          '/new': { get: { responses: { '201': response('Created') } } },
        }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not treat additions under previous wildcard or default coverage as expansion', () => {
    for (const covered of ['2XX', 'default']) {
      expect(
        compare(
          doc({ '/items': { get: { responses: { [covered]: response() } } } }),
          doc({ '/items': { get: { responses: { '202': response('Accepted') } } } }),
        ).diagnostics,
      ).toEqual([]);
    }
  });

  it('reports only codes that were not covered by a prior status range', () => {
    expect(
      compare(
        doc({ '/items': { get: { responses: { '2XX': response(), '404': response() } } } }),
        doc({
          '/items': {
            get: { responses: { '200': response(), '202': response(), '400': response() } },
          },
        }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('is deterministic across path, method and response order', () => {
    const before = doc({
      '/a': { get: { responses: { '200': response() } } },
      '/z': { post: { responses: { '200': response() } } },
    });
    const afterA = doc({
      '/z': { post: { responses: { '204': response(), '200': response(), '201': response() } } },
      '/a': { get: { responses: { '202': response(), '200': response() } } },
    });
    const afterB = doc({
      '/a': { get: { responses: { '200': response(), '202': response() } } },
      '/z': { post: { responses: { '201': response(), '200': response(), '204': response() } } },
    });
    expect(compare(before, afterA)).toEqual(compare(before, afterB));
    expect(
      compare(before, afterA).diagnostics.map((item) =>
        item.code === 'added-success-response' ? item.status : '',
      ),
    ).toEqual(['202', '201', '204']);
  });

  it('returns inconclusive for malformed status keys and incomplete inputs', () => {
    const valid = doc({ '/items': { get: { responses: { '200': response() } } } });
    for (const candidate of [
      doc({ '/items': { get: { responses: { '20X': response() } } } }),
      doc({ '/items': { get: { responses: { '2xx': response() } } } }),
      doc({ '/items': { get: { responses: { '600': response() } } } }),
      doc({
        '/items': { get: { responses: { '202': { $ref: '#/components/responses/Accepted' } } } },
      }),
      doc({ '/items': { get: {} } }),
      doc({ '/items': { get: { responses: null } } }),
    ]) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid).status).toBe('inconclusive');
    }
  });
});
