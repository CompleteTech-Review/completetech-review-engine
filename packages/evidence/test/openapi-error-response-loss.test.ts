import { describe, expect, it } from 'vitest';
import {
  OPENAPI_ERROR_RESPONSE_LOSS_VERSION,
  compareOpenApiErrorResponseLoss,
} from '../src/openapi-error-response-loss.js';

const doc = (paths: unknown) => ({
  openapi: '3.0.3',
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const response = (description = 'Error') => ({ description });
const compare = (before: unknown, after: unknown) => compareOpenApiErrorResponseLoss(before, after);

describe('offline OpenAPI error response loss', () => {
  it('distinguishes loss of an exact code from loss of all applicable documentation', () => {
    const before = doc({ '/items': { get: { responses: { '404': response() } } } });
    const after = doc({ '/items': { get: { responses: { '4XX': response('Client error') } } } });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_ERROR_RESPONSE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-error-response-declaration',
          path: '/items',
          method: 'get',
          status: '404',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('retains documentation through default but reports exact declaration removal', () => {
    const result = compare(
      doc({ '/items': { get: { responses: { '500': response() } } } }),
      doc({ '/items': { get: { responses: { default: response('Any error') } } } }),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'removed-error-response-declaration', status: '500' }),
    ]);
  });

  it('reports both exact and applicable documentation loss when no fallback remains', () => {
    const result = compare(
      doc({ '/items': { get: { responses: { '404': response() } } } }),
      doc({ '/items': { get: { responses: { '200': response('OK') } } } }),
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'removed-error-response-declaration', status: '404' }),
      expect.objectContaining({ code: 'lost-error-response-documentation', status: '404' }),
    ]);
  });

  it('ignores added error codes, unrelated operations, removed operations and success codes', () => {
    const before = doc({
      '/items': { get: { responses: { '200': response('OK'), '404': response() } } },
      '/gone': { delete: { responses: { '500': response() } } },
    });
    const after = doc({
      '/items': {
        get: { responses: { '200': response('OK'), '400': response(), '404': response() } },
      },
      '/other': { get: { responses: { '500': response() } } },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('marks unresolved response references inconclusive', () => {
    const referenced = doc({
      '/items': { get: { responses: { '404': { $ref: '#/components/responses/NotFound' } } } },
    });
    expect(compare(referenced, doc({ '/items': { get: { responses: {} } } }))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('produces stable diagnostics for reordered paths and response keys', () => {
    const beforeA = doc({
      '/z': { post: { responses: { '503': response(), '400': response() } } },
      '/a': { get: { responses: { '500': response(), '404': response() } } },
    });
    const beforeB = doc({
      '/a': { get: { responses: { '404': response(), '500': response() } } },
      '/z': { post: { responses: { '400': response(), '503': response() } } },
    });
    const after = doc({ '/z': { post: { responses: {} } }, '/a': { get: { responses: {} } } });
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
  });
});
