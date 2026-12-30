import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_MEDIA_DELTA_VERSION,
  compareOpenApiResponseMedia,
} from '../src/openapi-response-media-delta.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const media = (types: Record<string, unknown>) => ({ description: 'OK', content: types });
const compare = (before: unknown, after: unknown) => compareOpenApiResponseMedia(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_MEDIA_DELTA_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response media delta', () => {
  it('reports removal of one concrete media type among several on a retained response', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: { responses: { '200': media({ 'application/json': {}, 'text/plain': {} }) } },
          },
        }),
        doc({ '/items': { get: { responses: { '200': media({ 'application/json': {} }) } } } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_DELTA_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-response-media-type',
          path: '/items',
          method: 'get',
          status: '200',
          mediaType: 'text/plain',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged responses, additions and non-success statuses', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': media({ 'application/json': {} }),
            '404': media({ 'application/problem+json': {} }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': media({ 'application/json': {}, 'text/plain': {} }),
            '404': media({}),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_MEDIA_DELTA_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats media type names case-insensitively and rejects ambiguous duplicate spellings', () => {
    const before = doc({
      '/a': { get: { responses: { '200': media({ 'Application/JSON': {} }) } } },
    });
    const unchanged = doc({
      '/a': { get: { responses: { '200': media({ 'application/json': {} }) } } },
    });
    expect(compare(before, unchanged).diagnostics).toEqual([]);
    for (const types of [
      { 'application/json': {}, 'APPLICATION/JSON': {} },
      { 'application/*': {} },
      { '*/*': {} },
      { 'application/json; charset=utf-8': {} },
      { 'not-a-media-type': {} },
    ]) {
      expect(
        compare(doc({ '/a': { get: { responses: { '200': media(types) } } } }), unchanged),
      ).toEqual(inconclusive);
    }
  });

  it('does not duplicate removed operation or status findings', () => {
    const before = doc({
      '/gone': { get: { responses: { '200': media({ 'text/plain': {} }) } } },
      '/kept': {
        get: {
          responses: { '200': media({ 'text/plain': {} }), '201': media({ 'text/plain': {} }) },
        },
      },
    });
    const after = doc({ '/kept': { get: { responses: { '200': media({ 'text/plain': {} }) } } } });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('is deterministic across reordered path, method, status and media maps', () => {
    const beforeA = doc({
      '/z': { post: { responses: { '201': media({ 'text/plain': {}, 'application/json': {} }) } } },
      '/a': { get: { responses: { '200': media({ 'text/html': {}, 'application/xml': {} }) } } },
    });
    const beforeB = doc({
      '/a': { get: { responses: { '200': media({ 'application/xml': {}, 'text/html': {} }) } } },
      '/z': { post: { responses: { '201': media({ 'application/json': {}, 'text/plain': {} }) } } },
    });
    const after = doc({
      '/z': { post: { responses: { '201': media({}) } } },
      '/a': { get: { responses: { '200': media({}) } } },
    });
    expect(compare(beforeA, after)).toEqual(compare(beforeB, after));
    expect(compare(beforeA, after).diagnostics).toMatchObject([
      { path: '/a', mediaType: 'application/xml' },
      { path: '/a', mediaType: 'text/html' },
      { path: '/z', mediaType: 'application/json' },
      { path: '/z', mediaType: 'text/plain' },
    ]);
  });

  it('is inconclusive for unresolved references and malformed response content', () => {
    const valid = doc({ '/a': { get: { responses: { '200': media({ 'text/plain': {} }) } } } });
    for (const candidate of [
      doc({ '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }),
      doc({ '/a': { get: { responses: { '200': { description: 'OK', content: null } } } } }),
      doc({
        '/a': {
          get: { responses: { '200': { description: 'OK', content: { 'text/plain': null } } } },
        },
      }),
      doc({ '/a': { get: { responses: { '200': { description: 'OK', content: [] } } } } }),
      doc({ '/a': { get: { responses: { default: media({ 'text/plain': {} }) } } } }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('bounds decoded inputs and does not echo content or examples', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    const result = compare(
      doc({
        '/a': {
          get: { responses: { '200': media({ 'text/plain': { example: 'private sample' } }) } },
        },
      }),
      doc({ '/a': { get: { responses: { '200': media({}) } } } }),
    );
    expect(JSON.stringify(result)).not.toContain('private sample');
  });
});
