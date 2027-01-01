import { describe, expect, it } from 'vitest';
import {
  OPENAPI_LINK_QUERY_SOURCE_LOSS_VERSION,
  compareOpenApiLinkQuerySourceLoss,
} from '../src/openapi-link-query-source-loss.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const param = (name: string, location = 'query', required = location === 'path') => ({
  name,
  in: location,
  required,
});
const response = (links: unknown) => ({ '200': { description: 'OK', links } });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiLinkQuerySourceLoss(before, after);
const diagnostic = (details: Record<string, unknown>) => ({
  code: 'removed-link-query-source-parameter',
  ...details,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response link query source loss', () => {
  it('reports a retained link whose stable $request.query expression loses its source parameter', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            {
              name: 'tenantId',
              in: 'query',
              required: false,
              schema: { type: 'string', example: 'secret-sample' },
            },
          ],
          responses: response({
            next: {
              operationId: 'listMore',
              parameters: { tenant: '$request.query.tenantId' },
            },
          }),
        },
      },
      '/more': { get: { operationId: 'listMore', parameters: [param('tenant')] } },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [],
          responses: response({
            next: {
              operationId: 'listMore',
              parameters: { tenant: '$request.query.tenantId' },
            },
          }),
        },
      },
      '/more': { get: { operationId: 'listMore', parameters: [param('tenant')] } },
    });
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_LINK_QUERY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        diagnostic({
          source: { path: '/items', method: 'get' },
          status: '200',
          link: 'next',
          targetParameter: 'tenant',
          parameter: { name: 'tenantId', in: 'query' },
        }),
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret-sample');
  });

  it('handles inherited path declarations and operation-level overrides of duplicates', () => {
    const makeInherited = (pathParams: unknown[], opParams: unknown[]) =>
      doc({
        '/items': {
          parameters: pathParams,
          get: {
            parameters: opParams,
            responses: response({
              next: { operationId: 'target', parameters: { filter: '$request.query.filter' } },
            }),
          },
        },
        '/target': { get: { operationId: 'target' } },
      });

    // Inherited query parameter removed completely -> reported.
    expect(
      compare(makeInherited([param('filter')], []), makeInherited([], [])).diagnostics,
    ).toEqual([
      diagnostic({
        source: { path: '/items', method: 'get' },
        status: '200',
        link: 'next',
        targetParameter: 'filter',
        parameter: { name: 'filter', in: 'query' },
      }),
    ]);

    // Operation overrides path-level duplicate: valid, no diagnostic when still present.
    expect(
      compare(
        makeInherited([param('filter', 'query', false)], [param('filter', 'query', true)]),
        makeInherited([param('filter', 'query', false)], []),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_LINK_QUERY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    // Inherited parameter moved to operation level -> still exists, no diagnostic.
    expect(
      compare(makeInherited([param('filter')], []), makeInherited([], [param('filter')]))
        .diagnostics,
    ).toEqual([]);
  });

  it('ignores same names in header or cookie locations and compares query names case-sensitively', () => {
    const make = (params: unknown[], expr: string) =>
      doc({
        '/items': {
          get: {
            parameters: params,
            responses: response({
              next: { operationId: 'target', parameters: { id: expr } },
            }),
          },
        },
        '/target': { get: { operationId: 'target' } },
      });

    // Only header/cookie exist before -> no prior query source, no diagnostic.
    expect(
      compare(
        make([param('tenant', 'header'), param('tenant', 'cookie')], '$request.query.tenant'),
        make([], '$request.query.tenant'),
      ).diagnostics,
    ).toEqual([]);

    // Query parameter replaced by header/cookie with same name -> query source is lost.
    expect(
      compare(
        make([param('tenant', 'query')], '$request.query.tenant'),
        make([param('tenant', 'header'), param('tenant', 'cookie')], '$request.query.tenant'),
      ).diagnostics,
    ).toEqual([
      diagnostic({
        source: { path: '/items', method: 'get' },
        status: '200',
        link: 'next',
        targetParameter: 'id',
        parameter: { name: 'tenant', in: 'query' },
      }),
    ]);

    // Case-sensitive query names: TenantId renamed to tenantId -> TenantId is lost.
    expect(
      compare(
        make([param('TenantId', 'query')], '$request.query.TenantId'),
        make([param('tenantId', 'query')], '$request.query.TenantId'),
      ).diagnostics,
    ).toEqual([
      diagnostic({
        source: { path: '/items', method: 'get' },
        status: '200',
        link: 'next',
        targetParameter: 'id',
        parameter: { name: 'TenantId', in: 'query' },
      }),
    ]);
  });

  it('requires retained link, stable expression, stable destination binding, and existing prior source', () => {
    const base = (params: unknown[], links: Record<string, unknown>, includeSource = true) =>
      doc({
        ...(includeSource
          ? { '/items': { get: { parameters: params, responses: response(links) } } }
          : {}),
        '/target': { get: { operationId: 'target' } },
      });

    const withLink = base([param('q')], {
      next: { operationId: 'target', parameters: { out: '$request.query.q' } },
    });

    // Source operation removed together with link -> no diagnostic.
    expect(compare(withLink, base([], {}, false)).diagnostics).toEqual([]);

    // Link removed together with source parameter -> no diagnostic.
    expect(compare(withLink, base([], {})).diagnostics).toEqual([]);

    // Missing prior declaration -> no diagnostic.
    expect(
      compare(
        base([], { next: { operationId: 'target', parameters: { out: '$request.query.q' } } }),
        base([], { next: { operationId: 'target', parameters: { out: '$request.query.q' } } }),
      ).diagnostics,
    ).toEqual([]);

    // Expression changed -> not stable, no diagnostic.
    expect(
      compare(
        withLink,
        base([], {
          next: { operationId: 'target', parameters: { out: '$response.body#/q' } },
        }),
      ).diagnostics,
    ).toEqual([]);

    // Destination binding renamed -> not stable, no diagnostic.
    expect(
      compare(
        withLink,
        base([], {
          next: { operationId: 'target', parameters: { renamed: '$request.query.q' } },
        }),
      ).diagnostics,
    ).toEqual([]);

    // Non-direct / compound expressions are not evaluated.
    for (const expr of [
      '$response.body#/q',
      '$request.header.q',
      '$request.cookie.q',
      '$request.path.q',
      'prefix-{$request.query.q}',
      '$request.query.q#/sub',
    ]) {
      expect(
        compare(
          base([param('q')], { next: { operationId: 'target', parameters: { out: expr } } }),
          base([], { next: { operationId: 'target', parameters: { out: expr } } }),
        ).diagnostics,
      ).toEqual([]);
    }
  });

  it('excludes target signature changes and scopes same link names by response status', () => {
    const make = (
      sourceParams: unknown[],
      targetParams: unknown[],
      statuses: string[] = ['200', '201'],
    ) =>
      doc({
        '/items': {
          get: {
            parameters: sourceParams,
            responses: Object.fromEntries(
              statuses.map((status) => [
                status,
                {
                  description: 'OK',
                  links: {
                    next: {
                      operationRef: '#/paths/~1target/post',
                      parameters: { cursor: '$request.query.cursor' },
                    },
                  },
                },
              ]),
            ),
          },
        },
        '/target': { post: { parameters: targetParams } },
      });

    // Target loses 'cursor' parameter and gains required 'tenant' -> still complete, only source query loss reported.
    const result = compare(
      make([param('cursor')], [param('cursor', 'query', true)], ['200']),
      make([], [param('tenant', 'query', true)], ['200']),
    );
    expect(result).toEqual({
      validatorVersion: OPENAPI_LINK_QUERY_SOURCE_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        diagnostic({
          source: { path: '/items', method: 'get' },
          status: '200',
          link: 'next',
          targetParameter: 'cursor',
          parameter: { name: 'cursor', in: 'query' },
        }),
      ],
    });

    // Different response statuses keep link identities separate.
    const byStatus = compare(make([param('cursor')], [], ['200', '201']), make([], [], ['200']));
    expect(byStatus.diagnostics).toHaveLength(1);
    expect(byStatus.diagnostics[0]).toMatchObject({ status: '200', link: 'next' });
  });

  it('returns inconclusive for ambiguous references, duplicate parameters, and malformed inputs', () => {
    const valid = doc({ '/items': { get: { responses: response({}) } } });
    const invalids = [
      // Ambiguous operationId referenced by link.
      doc({
        '/items': {
          get: { responses: response({ next: { operationId: 'dup' } }) },
        },
        '/a': { get: { operationId: 'dup' } },
        '/b': { post: { operationId: 'dup' } },
      }),
      // Missing operationId.
      doc({
        '/items': {
          get: { responses: response({ next: { operationId: 'missing' } }) },
        },
      }),
      // Unresolved operationRef.
      doc({
        '/items': {
          get: { responses: response({ next: { operationRef: '#/paths/~1missing/get' } }) },
        },
      }),
      // Both operationId and operationRef.
      doc({
        '/items': {
          get: {
            responses: response({
              next: { operationId: 'a', operationRef: '#/paths/~1a/get' },
            }),
          },
        },
        '/a': { get: { operationId: 'a' } },
      }),
      // Duplicate query parameter in same operation parameters array.
      doc({
        '/items': {
          get: {
            parameters: [param('q'), param('q')],
            responses: response({}),
          },
        },
      }),
      // Duplicate query parameter in path-level parameters array.
      doc({
        '/items': {
          parameters: [param('q'), param('q')],
          get: { responses: response({}) },
        },
      }),
      // Invalid expression value type.
      doc({
        '/items': {
          get: {
            responses: response({
              next: { operationRef: '#/paths/~1items/get', parameters: { q: 42 } },
            }),
          },
        },
      }),
    ];
    for (const invalid of invalids) {
      expect(compare(invalid, valid)).toEqual({
        validatorVersion: OPENAPI_LINK_QUERY_SOURCE_LOSS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces deterministic diagnostics across permutations and enforces input bounds', () => {
    const build = (statuses: string[], paramOrder: string[], bindingOrder: string[]) =>
      doc({
        '/items': {
          get: {
            parameters: paramOrder.map((name) => param(name)),
            responses: Object.fromEntries(
              statuses.map((status) => [
                status,
                {
                  description: 'OK',
                  links: {
                    next: {
                      operationId: 'target',
                      parameters: Object.fromEntries(
                        bindingOrder.map((name) => [name, `$request.query.${name}`]),
                      ),
                    },
                  },
                },
              ]),
            ),
          },
        },
        '/target': { get: { operationId: 'target' } },
      });

    const first = compare(
      build(['200', '201'], ['a', 'b'], ['a', 'b']),
      build(['200', '201'], [], ['a', 'b']),
    );
    const second = compare(
      build(['201', '200'], ['b', 'a'], ['b', 'a']),
      build(['201', '200'], [], ['b', 'a']),
    );
    expect(first.diagnostics).toHaveLength(4);
    expect(first.diagnostics).toEqual(second.diagnostics);

    const maxArray = doc({
      '/items': { get: { parameters: Array.from({ length: 1000 }, (_, i) => param(`p${i}`)) } },
    });
    expect(compare(maxArray, maxArray).status).toBe('complete');
    expect(compare({ openapi: '3.1.0', paths: {}, extra: 'x'.repeat(512) }, maxArray).status).toBe(
      'inconclusive',
    );
    expect(() =>
      compare({ openapi: '3.1.0', paths: {}, extra: 'x'.repeat(513) }, maxArray),
    ).toThrow('invalid or oversized input');
    expect(() =>
      compare({ openapi: '3.1.0', paths: {}, extra: new Array(1001).fill(null) }, maxArray),
    ).toThrow('invalid or oversized input');
    const nested = (levels: number): unknown =>
      levels === 0 ? null : { child: nested(levels - 1) };
    expect(compare({ openapi: '3.1.0', paths: {}, extra: nested(10) }, maxArray).status).toBe(
      'inconclusive',
    );
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: nested(12) }, maxArray)).toThrow(
      'invalid or oversized input',
    );
    const cyclic: Record<string, unknown> = { openapi: '3.1.0', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, maxArray)).toThrow('invalid or oversized input');
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: sparse }, maxArray)).toThrow(
      'invalid or oversized input',
    );
  });
});
