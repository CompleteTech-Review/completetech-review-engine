import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseLinkBodyTargets as compare } from '../src/openapi-response-link-body-target.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const response = (links: unknown) => ({ '202': { description: 'Accepted', links } });
const target = (method: string, required: string[], extra: Record<string, unknown> = {}) => ({
  [method]: {
    operationId: 'submit',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: Object.fromEntries(required.map((p) => [p, { type: 'string' }])),
            required,
          },
        },
      },
    },
    ...extra,
  },
});
const source = (links: unknown) => ({ '/source': { post: { responses: response(links) } } });
const link = (requestBody: unknown) => ({ operationId: 'submit', requestBody });

describe('offline OpenAPI response link literal body target requirements', () => {
  it('attributes newly required target properties to every retained link sharing the target', () => {
    const before = doc({
      ...source({ first: link({ old: 'v' }), second: link({ old: 'v' }) }),
      '/target': target('post', ['old']),
    });
    const after = doc({
      ...source({ first: link({ old: 'v' }), second: link({ old: 'v' }) }),
      '/target': target('post', ['old', 'tenant']),
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'response-link-body-missing-required-properties',
          status: '202',
          link: 'first',
          target: { path: '/target', method: 'post' },
          missing: ['tenant'],
        },
        {
          code: 'response-link-body-missing-required-properties',
          status: '202',
          link: 'second',
          target: { path: '/target', method: 'post' },
          missing: ['tenant'],
        },
      ],
    });
  });

  it('accounts for literal body updates and only reports links that were previously compatible', () => {
    const make = (body: unknown, required: string[]) =>
      doc({ ...source({ next: link(body) }), '/target': target('post', required) });
    expect(compare(make({ a: 1 }, ['a']), make({ a: 1, b: 2 }, ['a', 'b'])).diagnostics).toEqual(
      [],
    );
    expect(compare(make({ a: 1 }, ['a']), make({ a: 1 }, ['a', 'b'])).diagnostics[0]).toMatchObject(
      { missing: ['b'] },
    );
    expect(
      compare(make({ a: 1 }, ['a', 'b']), make({ a: 1 }, ['a', 'b', 'c'])).diagnostics,
    ).toEqual([]);
  });

  it('isolates targets by HTTP method', () => {
    const before = doc({
      ...source({ next: link({ a: 1 }) }),
      '/target': {
        ...target('get', ['a']),
        post: {
          operationId: 'other',
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { a: {}, b: {} }, required: ['a'] },
              },
            },
          },
        },
      },
    });
    const after = doc({
      ...source({ next: link({ a: 1 }) }),
      '/target': {
        ...target('get', ['a']),
        post: {
          operationId: 'other',
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { a: {}, b: {} }, required: ['a', 'b'] },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for ambiguous ids, runtime body expressions, and unsupported schema references', () => {
    const ambiguous = doc({
      ...source({ next: link({ a: 1 }) }),
      '/one': target('post', ['a']),
      '/two': { put: { operationId: 'submit' } },
    });
    expect(compare(ambiguous, ambiguous).status).toBe('inconclusive');
    const expression = doc({
      ...source({ next: link('$response.body#/request') }),
      '/target': target('post', ['a']),
    });
    expect(compare(expression, expression).status).toBe('inconclusive');
    const external = doc({
      ...source({
        next: {
          operationRef: 'https://example.invalid/openapi.json#/paths/~1target/post',
          requestBody: { a: 1 },
        },
      }),
      '/target': target('post', ['a']),
    });
    expect(compare(external, external).status).toBe('inconclusive');
    const ref = doc({
      ...source({ next: link({ a: 1 }) }),
      '/target': {
        post: {
          operationId: 'submit',
          requestBody: {
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Body' } } },
          },
        },
      },
    });
    expect(compare(ref, ref).status).toBe('inconclusive');
  });

  it('accepts local operationRef resolution and keeps different methods distinct', () => {
    const make = (required: string[]) =>
      doc({
        ...source({ next: { operationRef: '#/paths/~1target/post', requestBody: { a: 1 } } }),
        '/target': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { a: {}, b: {} }, required },
                },
              },
            },
          },
          get: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { a: {}, b: {} }, required: ['a'] },
                },
              },
            },
          },
        },
      });
    expect(compare(make(['a']), make(['a', 'b'])).diagnostics[0]).toMatchObject({
      target: { method: 'post' },
      missing: ['b'],
    });
  });
});
