import { describe, expect, it } from 'vitest';
import {
  compareOpenApiServerPathPrefixes,
  OPENAPI_SERVER_PATH_PREFIX_VERSION,
} from '../src/openapi-server-path-prefix.js';

const doc = (paths: unknown, servers?: unknown, openapi = '3.0.3') => ({
  openapi,
  ...(servers !== undefined ? { servers } : {}),
  paths,
});
const server = (url: string, extra: Record<string, unknown> = {}) => ({ url, ...extra });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiServerPathPrefixes(before, after);

describe('offline OpenAPI server path prefix comparator', () => {
  it('exports validator version and detects a retained operation moving to a different prefix', () => {
    const result = compare(
      doc({ '/orders': { get: {}, post: {} } }, [server('https://api.example.com/v1')]),
      doc({ '/orders': { get: {}, post: {} } }, [server('https://api.example.com/v2')]),
    );
    expect(result).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'server-path-prefix-lost',
          path: '/orders',
          method: 'get',
          lostPrefixes: ['/v1'],
          addedPrefixes: ['/v2'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'server-path-prefix-lost',
          path: '/orders',
          method: 'post',
          lostPrefixes: ['/v1'],
          addedPrefixes: ['/v2'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('api.example.com');
    expect(JSON.stringify(result)).not.toContain('https://');
  });

  it('normalizes empty and single-slash root prefixes consistently', () => {
    expect(
      compare(
        doc({ '/health': { get: {} } }, [server('https://api.example.com')]),
        doc({ '/health': { get: {} } }, [server('https://api.example.com/')]),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    expect(
      compare(
        doc({ '/health': { get: {} } }, [server('https://api.example.com')]),
        doc({ '/health': { get: {} } }, [server('https://api.example.com/api')]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'server-path-prefix-lost',
        path: '/health',
        method: 'get',
        lostPrefixes: ['/'],
        addedPrefixes: ['/api'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('identifies a lost prefix even when another server stays available', () => {
    expect(
      compare(
        doc({ '/items': { get: {} } }, [
          server('https://api.example.com/v1'),
          server('https://api.example.com/v2'),
        ]),
        doc({ '/items': { get: {} } }, [server('https://api.example.com/v2')]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'server-path-prefix-lost',
        path: '/items',
        method: 'get',
        lostPrefixes: ['/v1'],
        addedPrefixes: [],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores server list reorder, duplicate entries, and purely additive prefixes', () => {
    expect(
      compare(
        doc({ '/items': { get: {} } }, [
          server('https://api.example.com/v1'),
          server('https://api.example.com/v2'),
          server('https://api.example.com/v1'),
        ]),
        doc({ '/items': { get: {} } }, [
          server('https://api.example.com/v2'),
          server('https://api.example.com/v1'),
        ]),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    expect(
      compare(
        doc({ '/items': { get: {} } }, [server('https://api.example.com/v1')]),
        doc({ '/items': { get: {} } }, [
          server('https://api.example.com/v1'),
          server('https://api.example.com/v2'),
        ]),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('supports OpenAPI 3.1.x and ignores non-retained operations', () => {
    expect(
      compare(
        doc(
          {
            '/removed': { delete: {} },
            '/kept': { get: {} },
          },
          [server('https://api.example.com/v1')],
          '3.1.0',
        ),
        doc(
          {
            '/kept': { get: {} },
            '/added': { post: {} },
          },
          [server('https://api.example.com/v1')],
          '3.1.1',
        ),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('applies operation, path, and root precedence for masked changes, new overrides, and restored prefixes', () => {
    const before = doc(
      {
        '/masked-path': {
          servers: [server('https://api.example.com/shared')],
          get: {},
        },
        '/masked-op': {
          get: { servers: [server('https://api.example.com/pinned')] },
          post: {},
        },
        '/new-override': {
          get: {},
        },
        '/restored': {
          servers: [server('https://api.example.com/legacy')],
          get: {},
        },
      },
      [server('https://api.example.com/v1')],
    );
    const after = doc(
      {
        '/masked-path': {
          servers: [server('https://api.example.com/shared')],
          get: {},
        },
        '/masked-op': {
          get: { servers: [server('https://api.example.com/pinned')] },
          post: {},
        },
        '/new-override': {
          get: { servers: [server('https://api.example.com/v2')] },
        },
        '/restored': {
          servers: [server('https://api.example.com/v2')],
          get: { servers: [server('https://api.example.com/legacy')] },
        },
      },
      [server('https://api.example.com/v2')],
    );
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'server-path-prefix-lost',
        path: '/masked-op',
        method: 'post',
        lostPrefixes: ['/v1'],
        addedPrefixes: ['/v2'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'server-path-prefix-lost',
        path: '/new-override',
        method: 'get',
        lostPrefixes: ['/v1'],
        addedPrefixes: ['/v2'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('supports explicit non-default HTTPS ports when origin is unchanged', () => {
    expect(
      compare(
        doc({ '/a': { get: {} } }, [server('https://api.example.com:8443/v1')]),
        doc({ '/a': { get: {} } }, [server('https://api.example.com:8443/v2')]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'server-path-prefix-lost',
        path: '/a',
        method: 'get',
        lostPrefixes: ['/v1'],
        addedPrefixes: ['/v2'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for templates, ambiguous URL forms, and origin changes', () => {
    const base = doc({ '/a': { get: {} } }, [server('https://api.example.com/v1')]);
    const unsupportedUrls = [
      'http://api.example.com/v1',
      'HTTPS://api.example.com/v1',
      'https://API.EXAMPLE.COM/v1',
      'https://api.example.com:443/v1',
      'https://api.example.com:08443/v1',
      'https://api.example.com:99999/v1',
      'https://api.example.com/{version}',
      'https://{env}.example.com/v1',
      'https://api.example.com/v1/',
      'https://api.example.com/v1//items',
      'https://api.example.com/v1/./items',
      'https://api.example.com/v1/../v2',
      'https://api.example.com/v1%2Fbeta',
      'https://api.example.com/v1?env=prod',
      'https://api.example.com/v1#frag',
      'https://user@api.example.com/v1',
      'https://api.example.com\\v1',
      ' https://api.example.com/v1',
      '/v1',
      '//api.example.com/v1',
      'https://other.example.com/v1',
      'https://api.example.com:8443/v1',
    ];
    for (const url of unsupportedUrls) {
      const result = compare(base, doc({ '/a': { get: {} } }, [server(url)]));
      expect(result, url).toEqual({
        validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }

    // Server template variables object is unsupported
    expect(
      compare(
        base,
        doc({ '/a': { get: {} } }, [
          server('https://api.example.com/v1', { variables: { env: { default: 'prod' } } }),
        ]),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    // Mixed origins on a retained operation
    expect(
      compare(
        doc({ '/a': { get: {} } }, [
          server('https://api.example.com/v1'),
          server('https://eu.example.com/v1'),
        ]),
        doc({ '/a': { get: {} } }, [
          server('https://api.example.com/v2'),
          server('https://eu.example.com/v2'),
        ]),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('returns inconclusive for incomplete, malformed, or unsupported documents', () => {
    const base = doc({ '/a': { get: {} } }, [server('https://api.example.com/v1')]);
    const invalidDocs = [
      null,
      { openapi: '2.0', paths: {}, servers: [server('https://api.example.com/v1')] },
      { openapi: '3.2.0', paths: {}, servers: [server('https://api.example.com/v1')] },
      { openapi: '3.0.3', servers: [server('https://api.example.com/v1')] },
      doc({ '/a': { get: {} } }),
      doc({ '/a': { get: {} } }, []),
      doc({ '/a': { get: {} } }, 'https://api.example.com/v1'),
      doc({ '/a': { get: {} } }, [{}]),
      doc({ '/a': { get: {} } }, [{ url: 'https://api.example.com/v1', description: 42 }]),
      doc({ '/a': { $ref: '#/paths/elsewhere' } }, [server('https://api.example.com/v1')]),
      doc({ '/a': { get: { callbacks: {} } } }, [server('https://api.example.com/v1')]),
      doc({ '/a': { get: { servers: [] } } }, [server('https://api.example.com/v1')]),
      doc({ '/a': { servers: [], get: {} } }, [server('https://api.example.com/v1')]),
    ];
    for (const candidate of invalidDocs) {
      expect(compare(base, candidate)).toEqual({
        validatorVersion: OPENAPI_SERVER_PATH_PREFIX_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces deterministic diagnostics regardless of key order and does not mutate inputs', () => {
    const beforeA = doc(
      {
        '/z': { post: {}, get: {} },
        '/a': { delete: {}, get: {} },
      },
      [server('https://api.example.com/v1'), server('https://api.example.com/beta')],
    );
    const beforeB = doc(
      {
        '/a': { get: {}, delete: {} },
        '/z': { get: {}, post: {} },
      },
      [server('https://api.example.com/beta'), server('https://api.example.com/v1')],
    );
    const after = doc(
      {
        '/z': { get: {}, post: {} },
        '/a': { get: {}, delete: {} },
      },
      [server('https://api.example.com/v2')],
    );
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(beforeA).toEqual(snapshot);
    expect(
      resultA.diagnostics.map((d) =>
        d.code === 'inconclusive' ? d.code : `${d.method} ${d.path}`,
      ),
    ).toEqual(['get /a', 'delete /a', 'get /z', 'post /z']);
  });

  it('bounds oversized, cyclic, and non-JSON inputs', () => {
    const valid = doc({}, [server('https://api.example.com/v1')]);
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.info = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}])), [
          server('https://api.example.com/v1'),
        ]),
        valid,
      ),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc({ '/a': { get: {} } }, [server(`https://api.example.com/${'a'.repeat(512)}`)]),
        valid,
      ),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare(
        doc({ '/a': { get: { operationId: undefined } } }, [server('https://api.example.com/v1')]),
        valid,
      ),
    ).toThrow('invalid or oversized input');
    expect(() => compare({ openapi: '3.0.3', paths: {}, info: { n: Number.NaN } }, valid)).toThrow(
      'invalid or oversized input',
    );
  });
});
