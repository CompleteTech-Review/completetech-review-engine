import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_MEDIA_LOSS_VERSION,
  compareOpenApiRequestMediaLoss,
} from '../src/openapi-request-media-loss.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const body = (content: Record<string, unknown>, required?: boolean) => ({
  content,
  ...(required === undefined ? {} : { required }),
});
const compare = (before: unknown, after: unknown) => compareOpenApiRequestMediaLoss(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_MEDIA_LOSS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request media loss', () => {
  it('reports a removed concrete media type on a retained operation and body', () => {
    expect(
      compare(
        doc({
          '/items': {
            post: { requestBody: body({ 'application/json': {}, 'application/xml': {} }) },
          },
        }),
        doc({ '/items': { post: { requestBody: body({ 'application/xml': {} }) } } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-request-media-type',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores additions, unchanged types, removed operations and body presence changes', () => {
    expect(
      compare(
        doc({
          '/items': { post: { requestBody: body({ 'application/json': {} }) } },
          '/gone': { put: { requestBody: body({ 'text/plain': {} }) } },
          '/new-body': { put: {} },
        }),
        doc({
          '/items': { post: { requestBody: body({ 'application/json': {}, 'text/plain': {} }) } },
          '/new-body': { put: { requestBody: body({}) } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('compares media names case-insensitively and rejects ambiguous duplicates', () => {
    expect(
      compare(
        doc({ '/items': { post: { requestBody: body({ 'Application/JSON': {} }) } } }),
        doc({ '/items': { post: { requestBody: body({ 'application/json': {} }) } } }),
      ).diagnostics,
    ).toEqual([]);
    const ambiguous = doc({
      '/items': { post: { requestBody: body({ 'application/json': {}, 'APPLICATION/JSON': {} }) } },
    });
    const valid = doc({ '/items': { post: { requestBody: body({ 'application/json': {} }) } } });
    expect(compare(ambiguous, valid)).toEqual(inconclusive);
  });

  it('keeps path and method identity distinct and orders findings deterministically', () => {
    const before = doc({
      '/same': {
        post: { requestBody: body({ 'text/plain': {} }) },
        put: { requestBody: body({ 'application/xml': {} }) },
      },
      '/same/child': { post: { requestBody: body({ 'application/json': {} }) } },
    });
    const after = doc({
      '/same': { put: { requestBody: body({}) }, post: { requestBody: body({}) } },
      '/same/child': { post: { requestBody: body({}) } },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/same', method: 'put', mediaType: 'application/xml' },
      { path: '/same', method: 'post', mediaType: 'text/plain' },
      { path: '/same/child', method: 'post', mediaType: 'application/json' },
    ]);
  });

  it('returns inconclusive for references, wildcard media and malformed request content', () => {
    const valid = doc({ '/items': { post: { requestBody: body({ 'text/plain': {} }) } } });
    for (const candidate of [
      doc({ '/items': { post: { requestBody: { $ref: '#/components/requestBodies/Body' } } } }),
      doc({ '/items': { post: { requestBody: body({ 'application/*': {} }) } } }),
      doc({ '/items': { post: { requestBody: { content: null } } } }),
      doc({ '/items': { post: { requestBody: body({ 'text/plain': null }) } } }),
      doc({
        '/items': {
          post: { requestBody: body({ 'text/plain': {} }, 'yes' as unknown as boolean) },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });
});
