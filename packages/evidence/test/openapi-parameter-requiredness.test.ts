import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
  compareOpenApiParameterRequiredness,
} from '../src/openapi-parameter-requiredness.js';
import { compareOpenApiRequiredParameters } from '../src/openapi-required-parameters.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const parameter = (name: string, location: 'query' | 'header' | 'cookie', required?: boolean) => {
  const result: Record<string, unknown> = { name, in: location };
  if (required !== undefined) result.required = required;
  return result;
};

const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterRequiredness(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI required query, header, and cookie parameters', () => {
  it('reports newly required cookies and optional-to-required cookie transitions with static_tool evidence', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: { parameters: [parameter('session', 'cookie', false)] },
            post: { parameters: [] },
          },
        }),
        doc({
          '/items': {
            get: { parameters: [parameter('session', 'cookie', true)] },
            post: { parameters: [parameter('csrf', 'cookie', true)] },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'post',
          parameter: { name: 'csrf', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats omitted required flags as false for cookies, queries, and headers', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                parameter('session', 'cookie'),
                parameter('page', 'query'),
                parameter('X-Token', 'header'),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [
                parameter('session', 'cookie', true),
                parameter('page', 'query', true),
                parameter('X-Token', 'header', true),
              ],
            },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'X-Token', in: 'header' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'page', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches the original query/header helper outputs on query/header-only documents', () => {
    const before = doc({
      '/items': {
        parameters: [parameter('token', 'query'), parameter('X-Key', 'header')],
        get: { parameters: [parameter('token', 'query', true)] },
        post: {},
      },
      '/removed': { get: { parameters: [parameter('q', 'query', true)] } },
    });
    const after = doc({
      '/items': {
        parameters: [parameter('token', 'query', true), parameter('x-key', 'header', true)],
        get: {
          parameters: [
            parameter('token', 'query', false),
            parameter('Authorization', 'header', true),
          ],
        },
        post: { parameters: [parameter('X-KEY', 'header', false)] },
      },
      '/added': { post: { parameters: [parameter('x', 'header', true)] } },
    });
    const original = compareOpenApiRequiredParameters(before, after);
    const expanded = compare(before, after);
    expect(expanded.status).toBe(original.status);
    expect(expanded.diagnostics).toEqual(original.diagnostics);
  });

  it('applies path-level cookie inheritance before operation overrides, including override removal', () => {
    const before = doc({
      '/items': {
        parameters: [parameter('session', 'cookie', false), parameter('theme', 'cookie', true)],
        get: { parameters: [parameter('session', 'cookie', true)] },
        post: { parameters: [parameter('theme', 'cookie', false)] },
      },
    });
    const after = doc({
      '/items': {
        parameters: [parameter('session', 'cookie', true), parameter('theme', 'cookie', true)],
        get: { parameters: [parameter('session', 'cookie', false)] },
        // Override removed on post, so required path-level theme now applies.
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'post',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'post',
          parameter: { name: 'theme', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches cookie names case-sensitively and treats case changes as distinct parameters', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [parameter('Session', 'cookie', true), parameter('Token', 'cookie', false)],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [parameter('session', 'cookie', true), parameter('token', 'cookie', true)],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'token', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('allows mixed locations sharing names and ignores reserved header names only for headers', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            parameter('shared', 'cookie', false),
            parameter('shared', 'header', false),
            parameter('shared', 'query', false),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            parameter('shared', 'cookie', true),
            parameter('shared', 'header', true),
            parameter('shared', 'query', true),
            parameter('Authorization', 'header', true),
            parameter('Authorization', 'cookie', true),
            parameter('accept', 'header', true),
            parameter('CONTENT-TYPE', 'header', true),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'Authorization', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'shared', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'shared', in: 'header' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'shared', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores optional cookie additions and removed or added operations', () => {
    expect(
      compare(
        doc({
          '/removed': { get: { parameters: [parameter('session', 'cookie', false)] } },
          '/kept': { get: {} },
        }),
        doc({
          '/kept': {
            get: {
              parameters: [parameter('session', 'cookie'), parameter('prefs', 'cookie', false)],
            },
          },
          '/added': { post: { parameters: [parameter('csrf', 'cookie', true)] } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('marks duplicate declarations in either scope and malformed required flags inconclusive', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({
        '/items': {
          parameters: [parameter('session', 'cookie'), parameter('session', 'cookie')],
          get: {},
        },
      }),
      doc({
        '/items': {
          get: { parameters: [parameter('session', 'cookie'), parameter('session', 'cookie')] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [parameter('X-Id', 'header'), parameter('x-id', 'header')] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [{ name: 'session', in: 'cookie', required: 'true' }] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [{ name: 'session', in: 'cookie', required: null }] },
        },
      }),
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('allows distinct cookie names differing only by case in the same scope', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [parameter('Sid', 'cookie', false), parameter('sid', 'cookie', false)],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [parameter('Sid', 'cookie', true), parameter('sid', 'cookie', false)],
            },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_REQUIREDNESS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-parameter',
          path: '/items',
          method: 'get',
          parameter: { name: 'Sid', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns fixed inconclusive diagnostics for references, unsupported locations, and ambiguous documents', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({ '/items': { parameters: [{ $ref: '#/components/parameters/Cookie' }], get: {} } }),
      doc({ '/items': { get: { parameters: [{ $ref: '#/components/parameters/Cookie' }] } } }),
      doc({
        '/items': {
          get: {
            parameters: [
              parameter('session', 'cookie'),
              { name: 'id', in: 'path', required: true },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'session', in: 'cookie', style: 'form' }],
          },
        },
      }),
      doc({ '/items': { get: { parameters: null } } }),
      doc({ '/items': { get: {} }, '/bad path': { get: {} } }),
      { openapi: '3.0.3', paths: {}, extra: true },
      { openapi: '2.0', paths: {} },
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('enforces graph bounds and refuses cyclic or oversized inputs', () => {
    const valid = doc({ '/items': { get: {} } });
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.paths = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');

    let deep: unknown = { name: 'a', in: 'cookie' };
    for (let i = 0; i < 14; i++) deep = { nested: deep };
    expect(() => compare(deep, valid)).toThrow('invalid or oversized input');

    const longString = doc({ '/items': { get: { operationId: 'x'.repeat(513) } } });
    expect(() => compare(valid, longString)).toThrow('invalid or oversized input');

    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 1001; i++) wide[`/p${i}`] = {};
    expect(() => compare(valid, doc(wide))).toThrow('invalid or oversized input');

    const sparse = [parameter('session', 'cookie')];
    sparse.length = 2;
    expect(() => compare(valid, doc({ '/items': { get: { parameters: sparse } } }))).toThrow(
      'invalid or oversized input',
    );
  });

  it('is deterministic and does not mutate inputs', () => {
    const before = doc({
      '/z': { post: { parameters: [parameter('b', 'cookie')] } },
      '/a': { get: { parameters: [parameter('X-Key', 'header')] } },
    });
    const after = doc({
      '/a': { get: { parameters: [parameter('x-key', 'header', true)] } },
      '/z': { post: { parameters: [parameter('b', 'cookie', true)] } },
    });
    const reorderedBefore = doc({
      '/a': { get: { parameters: [parameter('X-Key', 'header')] } },
      '/z': { post: { parameters: [parameter('b', 'cookie')] } },
    });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(reorderedBefore, after));
    expect(before).toEqual(snapshot);
  });
});
