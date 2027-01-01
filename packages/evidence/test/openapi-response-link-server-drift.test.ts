import { describe, expect, it } from 'vitest';
import {
  compareOpenApiResponseLinkServerDrift,
  OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION,
} from '../src/openapi-response-link-server-drift.js';

const doc = (paths: unknown, servers?: unknown) => ({
  openapi: '3.1.0',
  paths,
  ...(servers === undefined ? {} : { servers }),
});
const response = (links: unknown) => ({ '200': { description: 'OK', links } });
const server = (url: string, variables?: Record<string, unknown>) => ({
  url,
  ...(variables ? { variables } : {}),
});
const compare = (a: unknown, b: unknown) => compareOpenApiResponseLinkServerDrift(a, b);
const finding = (details: Record<string, unknown>) => ({
  code: 'changed-response-link-server-prefix',
  ...details,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response link server prefix drift', () => {
  it('uses caller supplied variable defaults and reports only the resolved prefix', () => {
    const make = (version: string) =>
      doc({
        '/source': {
          get: {
            responses: response({
              next: {
                operationId: 'target',
                server: server('https://api.example.com/{stage}/v1', {
                  stage: { default: version },
                }),
              },
            }),
          },
        },
        '/target': { post: { operationId: 'target' } },
      });
    const result = compare(make('blue'), make('green'));
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_SERVER_DRIFT_VERSION,
      status: 'complete',
      diagnostics: [
        finding({
          source: { path: '/source', method: 'get' },
          status: '200',
          link: 'next',
          target: { path: '/target', method: 'post' },
          beforePrefix: '/blue/v1',
          afterPrefix: '/green/v1',
        }),
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/api\.example|https:|[?@]/);
  });

  it('ignores equivalent resolved paths and keeps same named links at different coordinates independent', () => {
    const make = (flip: boolean) =>
      doc({
        '/source': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                links: {
                  next: {
                    operationId: 'one',
                    ...(flip ? {} : { server: server('https://a.example.test/v1') }),
                  },
                },
              },
              '201': {
                description: 'Created',
                links: {
                  next: {
                    operationId: 'two',
                    ...(flip ? { server: server('https://b.example.test/v2') } : {}),
                  },
                },
              },
            },
          },
        },
        '/one': { get: { operationId: 'one', servers: [server('https://a.example.test/v1')] } },
        '/two': { get: { operationId: 'two', servers: [server('https://b.example.test/v2')] } },
      });
    expect(compare(make(false), make(true)).diagnostics).toEqual([]);
  });

  it('reports a changed explicit override against a known target default and ignores changed targets', () => {
    const make = (target: string, prefix: string) =>
      doc({
        '/source': {
          get: {
            responses: response({
              next: { operationId: target, server: server(`https://api.example.test/${prefix}`) },
            }),
          },
        },
        '/one': {
          get: { operationId: 'one', servers: [server('https://api.example.test/default')] },
        },
        '/two': { post: { operationId: 'two' } },
      });
    expect(compare(make('one', 'custom'), make('two', 'other')).diagnostics).toEqual([]);
    const absentToOverride = (explicit: boolean) =>
      doc({
        '/source': {
          get: {
            responses: response({
              next: {
                operationId: 'one',
                ...(explicit ? { server: server('https://api.example.test/custom') } : {}),
              },
            }),
          },
        },
        '/one': {
          get: { operationId: 'one', servers: [server('https://api.example.test/default')] },
        },
      });
    expect(compare(absentToOverride(false), absentToOverride(true)).diagnostics).toEqual([
      finding({
        source: { path: '/source', method: 'get' },
        status: '200',
        link: 'next',
        target: { path: '/one', method: 'get' },
        beforePrefix: '/default',
        afterPrefix: '/custom',
      }),
    ]);
  });

  it('is inconclusive for unresolved or ambiguous server templates and changed origins', () => {
    const base = doc(
      {
        '/source': { get: { responses: response({ next: { operationId: 'target' } }) } },
        '/target': { get: { operationId: 'target' } },
      },
      [server('https://api.example.test/v1')],
    );
    const changed = (url: string, variables?: Record<string, unknown>) =>
      doc(
        {
          '/source': {
            get: {
              responses: response({
                next: { operationId: 'target', server: server(url, variables) },
              }),
            },
          },
          '/target': { get: { operationId: 'target' } },
        },
        [server('https://api.example.test/v1')],
      );
    expect(
      compare(
        base,
        changed('https://{region}.example.test/{stage}', { region: { default: 'west' } }),
      ).status,
    ).toBe('inconclusive');
    expect(compare(base, changed('https://other.example.test/v2')).status).toBe('inconclusive');
    const ambiguous = doc({
      '/source': { get: { responses: response({ next: { operationId: 'target' } }) } },
      '/target': {
        get: {
          operationId: 'target',
          servers: [server('https://api.example.test/a'), server('https://api.example.test/b')],
        },
      },
    });
    expect(compare(ambiguous, base).status).toBe('inconclusive');
  });
});
