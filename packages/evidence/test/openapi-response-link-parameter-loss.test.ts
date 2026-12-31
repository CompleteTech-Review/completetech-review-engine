import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION,
  compareOpenApiResponseLinkParameterLoss,
} from '../src/openapi-response-link-parameter-loss.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const param = (name: string, required = false, location = 'query') => ({
  name,
  in: location,
  required,
});
const response = (links: unknown) => ({ '200': { description: 'OK', links } });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseLinkParameterLoss(before, after);
const diagnostic = (code: string, details: Record<string, unknown>) => ({
  code,
  ...details,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response link parameter binding loss', () => {
  it('reports a removed binding only when the retained target still requires it', () => {
    const before = doc({
      '/source': {
        get: {
          responses: response({
            next: { operationId: 'target', parameters: { id: '$response.body#/id' } },
          }),
        },
      },
      '/target': { get: { operationId: 'target', parameters: [param('id', true)] } },
    });
    const after = doc({
      '/source': {
        get: { responses: response({ next: { operationId: 'target', parameters: {} } }) },
      },
      '/target': { get: { operationId: 'target', parameters: [param('id', true)] } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_PARAMETER_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        diagnostic('removed-required-link-parameter-binding', {
          source: { path: '/source', method: 'get' },
          status: '200',
          link: 'next',
          target: { path: '/target', method: 'get' },
          parameter: { name: 'id', in: 'query' },
        }),
      ],
    });
  });

  it('scopes same link names by response status and ignores removed or optional target requirements', () => {
    const make = (statuses: Record<string, { targetRequired: boolean; bound: boolean }>) =>
      doc({
        '/source': {
          get: {
            responses: Object.fromEntries(
              Object.entries(statuses).map(([status, v]) => [
                status,
                {
                  description: 'OK',
                  links: {
                    next: {
                      operationId: 'target',
                      ...(v.bound ? { parameters: { id: '$response.body#/id' } } : {}),
                    },
                  },
                },
              ]),
            ),
          },
        },
        '/target': { get: { operationId: 'target', parameters: [param('id', true)] } },
      });
    const before = make({
      '200': { targetRequired: true, bound: true },
      '201': { targetRequired: true, bound: true },
    });
    const after = make({
      '200': { targetRequired: true, bound: false },
      '201': { targetRequired: true, bound: true },
    });
    expect(compare(before, after).diagnostics).toHaveLength(1);
    expect(compare(before, after).diagnostics[0]).toMatchObject({ status: '200', link: 'next' });
    const optional = doc({
      '/source': {
        get: { responses: response({ next: { operationId: 'target', parameters: {} } }) },
      },
      '/target': { get: { operationId: 'target', parameters: [param('id')] } },
    });
    expect(compare(before, optional).diagnostics).toEqual([]);
  });

  it('distinguishes newly required target parameters and changed targets from lost bindings', () => {
    const make = (target: string, params: unknown[], mapping: Record<string, string>) =>
      doc({
        '/source': {
          get: { responses: response({ next: { operationId: target, parameters: mapping } }) },
        },
        '/one': { get: { operationId: 'one', parameters: params } },
        '/two': { post: { operationId: 'two', parameters: [param('id', true)] } },
      });
    const before = make('one', [param('id', true)], { id: '$response.body#/id' });
    const newlyRequired = make('one', [param('id', true), param('tenant', true)], {
      id: '$response.body#/id',
    });
    expect(compare(before, newlyRequired).diagnostics).toEqual([
      diagnostic('new-required-link-target-parameter', {
        source: { path: '/source', method: 'get' },
        status: '200',
        link: 'next',
        target: { path: '/one', method: 'get' },
        parameter: { name: 'tenant', in: 'query' },
      }),
    ]);
    expect(compare(before, make('two', [param('id', true)], {})).diagnostics).toEqual([
      diagnostic('changed-response-link-target', {
        source: { path: '/source', method: 'get' },
        status: '200',
        link: 'next',
        beforeTarget: { path: '/one', method: 'get' },
        afterTarget: { path: '/two', method: 'post' },
      }),
    ]);
  });

  it('resolves local operationRef and compares reordered parameter maps without mutation', () => {
    const before = doc({
      '/source': {
        get: {
          responses: response({
            next: {
              operationRef: '#/paths/~1target/post',
              parameters: { a: '$request.path.a', b: '$request.path.b' },
            },
          }),
        },
      },
      '/target': { post: { parameters: [param('a', true, 'path'), param('b', true, 'path')] } },
    });
    const after = doc({
      '/source': {
        get: {
          responses: response({
            next: {
              operationRef: '#/paths/~1target/post',
              parameters: { b: '$request.path.b', a: '$request.path.a' },
            },
          }),
        },
      },
      '/target': { post: { parameters: [param('b', true, 'path'), param('a', true, 'path')] } },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for malformed, incomplete, ambiguous, or unresolved inventories', () => {
    const valid = doc({ '/source': { get: { responses: response({}) } } });
    const linked = (link: unknown) =>
      doc({
        '/source': { get: { responses: { '200': { description: 'OK', links: { x: link } } } } },
      });
    const invalids = [
      linked({ operationId: 'missing' }),
      linked({ operationRef: '#/paths/~1missing/get' }),
      linked({ operationId: 'a', operationRef: '#/paths/~1x/get' }),
      linked({ operationId: 'a', parameters: { missing: '$response.body#/x' } }),
      linked({ operationId: 'a', parameters: { id: 3 } }),
      doc({
        '/source': {
          get: { responses: { '200': { links: { x: { operationId: 'dup' } } } } },
        },
        '/a': { get: { operationId: 'dup' } },
        '/b': { post: { operationId: 'dup' } },
      }),
    ];
    for (const value of invalids) expect(compare(value, valid).status).toBe('inconclusive');
  });

  it('is deterministic across path, response, and map permutations and enforces input bounds', () => {
    const source = (order: string[]) =>
      doc({
        '/source': {
          get: {
            responses: Object.fromEntries(
              order.map((status) => [
                status,
                {
                  description: 'OK',
                  links: { next: { operationId: 'target', parameters: {} } },
                },
              ]),
            ),
          },
        },
        '/target': {
          get: { operationId: 'target', parameters: [param('a', true), param('b', true)] },
        },
      });
    const retained = (order: string[]) =>
      doc({
        '/source': {
          get: {
            responses: Object.fromEntries(
              order.map((status) => [
                status,
                {
                  description: 'OK',
                  links: {
                    next: {
                      operationId: 'target',
                      parameters: { b: '$response.body#/b', a: '$response.body#/a' },
                    },
                  },
                },
              ]),
            ),
          },
        },
        '/target': {
          get: { operationId: 'target', parameters: [param('b', true), param('a', true)] },
        },
      });
    expect(compare(source(['200', '201']), retained(['200', '201'])).diagnostics).toEqual(
      compare(source(['201', '200']), retained(['201', '200'])).diagnostics,
    );
    const maxArray = doc({
      '/target': { get: { parameters: Array.from({ length: 1000 }, (_, i) => param(`p${i}`)) } },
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
