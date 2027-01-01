import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION,
  compareOpenApiResponseHeaderPatterns,
} from '../src/openapi-response-header-patterns.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const header = (pattern?: string) => ({
  schema: pattern === undefined ? { type: 'string' } : { type: 'string', pattern },
});
const response = (headers: Record<string, unknown>) => ({ description: 'OK', headers });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderPatterns(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};
const diagnostic = (code: string, status: string, name = 'x-token') => ({
  code,
  path: '/items',
  method: 'get',
  status,
  header: name,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response header pattern changes', () => {
  it('matches case-only header renames and reports changed text without exposing patterns', () => {
    const before = doc({
      '/items': { get: { responses: { '200': response({ 'X-Token': header('opaque old') }) } } },
    });
    const after = doc({
      '/items': { get: { responses: { '200': response({ 'x-token': header('opaque new') }) } } },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_PATTERNS_VERSION,
      status: 'complete',
      diagnostics: [diagnostic('changed-response-header-pattern', '200')],
    });
    expect(JSON.stringify(result)).not.toContain('opaque');
  });

  it('reports removed patterns and keeps each response status independent', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'X-Token': header('^secret$'), 'X-Other': header('^old$') }),
            '201': response({ 'X-Token': header('^same$') }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'x-token': header(), 'x-other': header('^new$') }),
            '201': response({ 'x-token': header('^same$') }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      diagnostic('changed-response-header-pattern', '200', 'x-other'),
      diagnostic('removed-response-header-pattern', '200'),
    ]);
  });

  it('ignores added patterns, unchanged patterns, removed headers and added statuses', () => {
    const before = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Same': header('same'), 'X-New': header() }) } },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'x-same': header('same'), 'x-new': header('added') }),
            '201': response({ 'X-Added': header('new') }),
          },
        },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
    const removed = doc({ '/items': { get: { responses: { '200': response({}) } } } });
    expect(compare(before, removed)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('treats duplicate case variants, external references and unsupported schemas conservatively', () => {
    const valid = doc({
      '/items': { get: { responses: { '200': response({ 'X-Token': header('old') }) } } },
    });
    const ambiguous = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'X-Token': header('old'), 'x-token': header('new') }),
          },
        },
      },
    });
    const ref = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'X-Token': { schema: { $ref: '#/components/schemas/Token' } } }),
          },
        },
      },
    });
    const unsupported = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Token': { schema: { type: 'array' } } }) } },
      },
    });
    for (const candidate of [ambiguous, ref, unsupported, doc({}, '3.1.0')]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects content-based headers and is deterministic under input reordering', () => {
    const old = doc({
      '/items': {
        get: {
          responses: {
            '201': response({ 'X-Token': header('old') }),
            '200': response({ 'X-Body': header('body') }),
          },
        },
      },
    });
    const next = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'x-body': { content: { 'text/plain': { schema: { type: 'string' } } } },
            }),
            '201': response({ 'x-token': header('new') }),
          },
        },
      },
    });
    const reordered = doc({
      '/items': {
        get: {
          responses: {
            '201': response({ 'x-token': header('new') }),
            '200': response({
              'x-body': { content: { 'text/plain': { schema: { type: 'string' } } } },
            }),
          },
        },
      },
    });
    expect(compare(old, next)).toEqual(inconclusive);
    expect(compare(old, reordered)).toEqual(inconclusive);
  });
});
