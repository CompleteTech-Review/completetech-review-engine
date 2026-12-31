import { describe, expect, it } from 'vitest';
import {
  OPENAPI_COOKIE_CONTRACT_VERSION,
  compareOpenApiCookieContract,
} from '../src/openapi-cookie-contract.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const param = (
  name: string,
  location: 'cookie' | 'query' | 'header' | 'path',
  required = false,
) => ({
  name,
  in: location,
  required,
});
const compare = (before: unknown, after: unknown) => compareOpenApiCookieContract(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI required cookie parameter contract', () => {
  it('reports newly required and optional-to-required cookies with static evidence', () => {
    expect(
      compare(
        doc({
          '/session': {
            get: { parameters: [param('sid', 'cookie')] },
            post: { parameters: [] },
          },
        }),
        doc(
          {
            '/session': {
              get: { parameters: [param('sid', 'cookie', true)] },
              post: { parameters: [param('csrf', 'cookie', true)] },
            },
          },
          '3.1.0',
        ),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-cookie',
          path: '/session',
          method: 'get',
          parameter: { name: 'sid', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-cookie',
          path: '/session',
          method: 'post',
          parameter: { name: 'csrf', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves path-level inheritance and operation-level override to optional', () => {
    const before = doc({
      '/items': {
        parameters: [param('session', 'cookie'), param('theme', 'cookie', true)],
        get: {},
        post: { parameters: [param('session', 'cookie', true)] },
      },
    });
    const after = doc({
      '/items': {
        parameters: [param('session', 'cookie', true), param('theme', 'cookie', true)],
        get: {},
        post: { parameters: [param('session', 'cookie', false)] },
        delete: { parameters: [param('session', 'cookie', true)] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-cookie',
          path: '/items',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports simultaneous methods on the same path independently', () => {
    const before = doc({
      '/account': {
        get: { parameters: [param('sid', 'cookie')] },
        put: { parameters: [param('sid', 'cookie', true)] },
        patch: {},
        delete: { parameters: [param('csrf', 'cookie')] },
      },
    });
    const after = doc({
      '/account': {
        get: { parameters: [param('sid', 'cookie', true)] },
        put: { parameters: [param('sid', 'cookie', true)] },
        patch: { parameters: [param('sid', 'cookie', true)] },
        delete: { parameters: [param('csrf', 'cookie', true)] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-cookie',
          path: '/account',
          method: 'get',
          parameter: { name: 'sid', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-cookie',
          path: '/account',
          method: 'delete',
          parameter: { name: 'csrf', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-required-cookie',
          path: '/account',
          method: 'patch',
          parameter: { name: 'sid', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches cookie names case-sensitively and treats distinct casings separately', () => {
    const before = doc({
      '/prefs': {
        get: {
          parameters: [param('Session', 'cookie', true), param('session', 'cookie', false)],
        },
      },
    });
    const after = doc({
      '/prefs': {
        get: {
          parameters: [param('Session', 'cookie', true), param('session', 'cookie', true)],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-cookie',
          path: '/prefs',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const renamed = compare(
      doc({ '/prefs': { get: { parameters: [param('Session', 'cookie', true)] } } }),
      doc({ '/prefs': { get: { parameters: [param('session', 'cookie', true)] } } }),
    );
    expect(renamed).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-cookie',
          path: '/prefs',
          method: 'get',
          parameter: { name: 'session', in: 'cookie' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unrelated query parameters with the same name', () => {
    const before = doc({
      '/items': {
        parameters: [param('token', 'query', false)],
        get: { parameters: [param('token', 'cookie', true)] },
      },
    });
    const after = doc({
      '/items': {
        parameters: [param('token', 'query', true)],
        get: { parameters: [param('token', 'cookie', true)] },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const cookieAddedAlongsideQuery = compare(
      doc({ '/items': { get: { parameters: [param('token', 'query', true)] } } }),
      doc({
        '/items': {
          get: { parameters: [param('token', 'query', true), param('token', 'cookie', true)] },
        },
      }),
    );
    expect(cookieAddedAlongsideQuery.diagnostics).toEqual([
      {
        code: 'new-required-cookie',
        path: '/items',
        method: 'get',
        parameter: { name: 'token', in: 'cookie' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores removed operations, added operations, and optional cookie additions', () => {
    expect(
      compare(
        doc({
          '/removed': { get: { parameters: [param('sid', 'cookie', true)] } },
          '/kept': { get: {} },
        }),
        doc({
          '/kept': { get: { parameters: [param('sid', 'cookie')] } },
          '/added': { post: { parameters: [param('sid', 'cookie', true)] } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_COOKIE_CONTRACT_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('refuses ambiguous duplicates in path-level or operation-level parameter arrays', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({
        '/items': { parameters: [param('sid', 'cookie'), param('sid', 'cookie')], get: {} },
      }),
      doc({
        '/items': {
          get: { parameters: [param('sid', 'cookie', false), param('sid', 'cookie', true)] },
        },
      }),
      doc({
        '/items': {
          get: { parameters: [param('q', 'query'), param('q', 'query')] },
        },
      }),
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for references, malformed declarations and unsupported shapes', () => {
    const valid = doc({ '/items': { get: {} } });
    const cases = [
      doc({ '/items': { parameters: [{ $ref: '#/components/parameters/Sid' }], get: {} } }),
      doc({ '/items': { get: { parameters: [{ $ref: '#/components/parameters/Sid' }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'sid', in: 'cookie', required: 'true' }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'sid', in: 'cookie', required: null }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'sid', in: 'cookie', style: 'form' }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'sid', in: 'body' }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'bad name', in: 'cookie' }] } } }),
      doc({ '/items': { get: { parameters: [{ name: 'id', in: 'path', required: false }] } } }),
      doc({ '/items': { get: { parameters: null } } }),
      doc({ '/bad path': { get: {} } }),
      { openapi: '2.0', paths: {} },
      { openapi: '3.0.3', paths: {}, components: {} },
    ];
    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects sparse arrays and enforces work limits', () => {
    const valid = doc({ '/items': { get: {} } });

    const sparse = Array(2);
    sparse[1] = param('sid', 'cookie', true);
    expect(() => compare(valid, doc({ '/items': { get: { parameters: sparse } } }))).toThrow(
      'invalid or oversized input',
    );

    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(valid, cyclic)).toThrow('invalid or oversized input');

    let deep: unknown = null;
    for (let i = 0; i < 13; i += 1) deep = { nested: deep };
    expect(() => compare(valid, doc({ '/items': { get: { responses: deep } } }))).toThrow(
      'invalid or oversized input',
    );

    const longString = 'a'.repeat(513);
    expect(() => compare(valid, doc({ '/items': { get: { operationId: longString } } }))).toThrow(
      'invalid or oversized input',
    );

    const tooManyKeys: Record<string, number> = {};
    for (let i = 0; i < 1001; i += 1) tooManyKeys[`k${i}`] = i;
    expect(() => compare(valid, doc({ '/items': { get: { responses: tooManyKeys } } }))).toThrow(
      'invalid or oversized input',
    );

    const oversized: Record<string, unknown> = {};
    for (let i = 0; i < 25; i += 1) {
      oversized[`b${i}`] = Array.from({ length: 850 }, (_, j) => j);
    }
    expect(() => compare(valid, doc({ '/items': { get: { responses: oversized } } }))).toThrow(
      'invalid or oversized input',
    );
  });

  it('is deterministic and does not mutate inputs', () => {
    const before = doc({
      '/z': { post: { parameters: [param('csrf', 'cookie')] } },
      '/a': { get: { parameters: [param('Session', 'cookie')] } },
    });
    const after = doc({
      '/a': { get: { parameters: [param('Session', 'cookie', true)] } },
      '/z': { post: { parameters: [param('csrf', 'cookie', true)] } },
    });
    const reorderedBefore = doc({
      '/a': { get: { parameters: [param('Session', 'cookie')] } },
      '/z': { post: { parameters: [param('csrf', 'cookie')] } },
    });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(reorderedBefore, after));
    expect(before).toEqual(snapshot);
  });
});
