import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUIRED_PARAMETERS_VERSION,
  compareOpenApiRequiredParameters,
} from '../src/openapi-required-parameters.js';
import { compareOpenApiOperations } from '../src/openapi-operation-delta.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const parameter = (name: string, location: 'query' | 'header', required = false) => ({
  name,
  in: location,
  required,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequiredParameters(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUIRED_PARAMETERS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI required query and header parameters', () => {
  it('reports required additions and optional-to-required transitions with static evidence', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: { parameters: [parameter('page', 'query')] },
            post: { parameters: [] },
          },
        }),
        doc({
          '/items': {
            get: { parameters: [parameter('page', 'query', true)] },
            post: { parameters: [parameter('X-Token', 'header', true)] },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUIRED_PARAMETERS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'page', in: 'query' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'post',
          parameter: { name: 'X-Token', in: 'header' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves inherited parameters and operation overrides by location and name', () => {
    const before = doc({
      '/items': {
        parameters: [parameter('token', 'query'), parameter('X-Key', 'header')],
        get: { parameters: [parameter('token', 'query', true)] },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [parameter('token', 'query', true), parameter('x-key', 'header', true)],
        get: { parameters: [parameter('token', 'query', false)] },
        post: { parameters: [parameter('X-KEY', 'header', false)] },
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          method: 'get',
          parameter: { name: 'x-key', in: 'header' },
        },
        {
          code: 'new-required-parameter',
          method: 'post',
          parameter: { name: 'token', in: 'query' },
        },
      ],
    });
  });

  it('preserves query case, matches header names case-insensitively, and allows same names in both locations', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [parameter('Token', 'query'), parameter('X-Id', 'header')],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [parameter('Token', 'query', true), parameter('x-id', 'header', true)],
            },
          },
        }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'new-required-parameter', parameter: { name: 'x-id', in: 'header' } },
        { code: 'new-required-parameter', parameter: { name: 'Token', in: 'query' } },
      ],
    });
    expect(
      compare(
        doc({
          '/items': {
            get: { parameters: [parameter('shared', 'query'), parameter('shared', 'header')] },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [parameter('shared', 'header', true), parameter('shared', 'query', true)],
            },
          },
        }),
      ).diagnostics,
    ).toHaveLength(2);
  });

  it('matches the operation delta checker payload and its ignored header set', () => {
    const before = doc({ '/items': { get: {} } });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            parameter('Authorization', 'header', true),
            parameter('accept', 'header', true),
            parameter('CONTENT-TYPE', 'header', true),
            parameter('X-Request-Id', 'header', true),
          ],
        },
      },
    });
    const required = compare(before, after);
    const operations = compareOpenApiOperations(before, after);
    expect(required.diagnostics).toEqual(operations.diagnostics);
    expect(required.diagnostics).toEqual([
      {
        code: 'new-required-parameter',
        path: '/items',
        method: 'get',
        parameter: { name: 'X-Request-Id', in: 'header' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores optional additions and removed or added operations', () => {
    expect(
      compare(
        doc({
          '/removed': { get: { parameters: [parameter('q', 'query')] } },
          '/kept': { get: {} },
        }),
        doc({
          '/kept': { get: { parameters: [parameter('q', 'query')] } },
          '/added': { post: { parameters: [parameter('token', 'header', true)] } },
        }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('marks duplicate declarations in either scope and malformed flags inconclusive', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({
        '/items': { parameters: [parameter('q', 'query'), parameter('q', 'query')], get: {} },
      }),
      doc({
        '/items': {
          get: { parameters: [parameter('X-Id', 'header'), parameter('x-id', 'header')] },
        },
      }),
      doc({ '/items': { get: { parameters: [{ name: 'q', in: 'query', required: 'true' }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'q', in: 'query', required: null }] } } }),
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for references, unsupported locations and ambiguous document shapes', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({ '/items': { parameters: [{ $ref: '#/components/parameters/Q' }], get: {} } }),
      doc({ '/items': { get: { parameters: [{ $ref: '#/components/parameters/Q' }] } } }),
      doc({
        '/items': { get: { parameters: [parameter('id', 'query'), { name: 'id', in: 'path' }] } },
      }),
      doc({ '/items': { get: { parameters: null } } }),
      doc({ '/items': { get: {} }, '/bad path': { get: {} } }),
      { openapi: '3.0.3', paths: {}, extra: true },
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('is deterministic and does not mutate inputs', () => {
    const before = doc({
      '/z': { post: { parameters: [parameter('b', 'query')] } },
      '/a': { get: { parameters: [parameter('X-Key', 'header')] } },
    });
    const after = doc({
      '/a': { get: { parameters: [parameter('x-key', 'header', true)] } },
      '/z': { post: { parameters: [parameter('b', 'query', true)] } },
    });
    const reorderedBefore = doc({
      '/a': { get: { parameters: [parameter('X-Key', 'header')] } },
      '/z': { post: { parameters: [parameter('b', 'query')] } },
    });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(reorderedBefore, after));
    expect(before).toEqual(snapshot);
  });
});
