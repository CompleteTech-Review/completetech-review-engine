import { describe, expect, it } from 'vitest';
import {
  OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
  compareOpenApiHeaderObjectSerialization,
} from '../src/openapi-header-object-serialization.js';

const doc = (paths: unknown) => ({
  openapi: '3.0.3',
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const header = (
  name: string,
  options: { explode?: unknown; style?: unknown; properties?: unknown } = {},
) => ({
  name,
  in: 'header',
  ...(options.style !== undefined ? { style: options.style } : {}),
  ...(options.explode !== undefined ? { explode: options.explode } : {}),
  schema: {
    type: 'object',
    properties: options.properties ?? { first: { type: 'string' }, second: { type: 'integer' } },
  },
});

const query = (name: string) => ({
  name,
  in: 'query',
  schema: { type: 'array', items: { type: 'string' } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiHeaderObjectSerialization(before, after);
const complete = {
  validatorVersion: OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
  status: 'complete',
  diagnostics: [],
};

describe('offline OpenAPI header object serialization comparison', () => {
  it('normalizes omitted explode to false for simple and matches explicit false', () => {
    const implicit = doc({ '/items': { get: { parameters: [header('X-Meta')] } } });
    const explicit = doc({
      '/items': { get: { parameters: [header('X-Meta', { style: 'simple', explode: false })] } },
    });
    expect(compare(implicit, explicit)).toEqual(complete);
    expect(compare(explicit, implicit)).toEqual(complete);
  });

  it('reports both transitions between key/value lists and exploded key=value forms', () => {
    for (const [beforeExplode, afterExplode] of [
      [false, true],
      [true, false],
    ]) {
      const result = compare(
        doc({ '/items': { get: { parameters: [header('X-Meta', { explode: beforeExplode })] } } }),
        doc({ '/items': { get: { parameters: [header('X-Meta', { explode: afterExplode })] } } }),
      );
      expect(result).toEqual({
        validatorVersion: OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
        status: 'complete',
        diagnostics: [
          {
            code: 'changed-header-object-serialization',
            path: '/items',
            method: 'get',
            header: 'X-Meta',
            before: { style: 'simple', explode: beforeExplode },
            after: { style: 'simple', explode: afterExplode },
            evidenceLevel: 'static_tool',
          },
        ],
      });
    }
  });

  it('matches header names case-insensitively and preserves distinct operation identities', () => {
    const before = doc({ '/items': { parameters: [header('X-Meta')], get: {}, post: {} } });
    const after = doc({
      '/items': { parameters: [header('x-meta', { explode: true })], get: {}, post: {} },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { method: 'get', header: 'x-meta' },
        { method: 'post', header: 'x-meta' },
      ],
    });
  });

  it('applies operation overrides independently from inherited headers', () => {
    const before = doc({
      '/items': {
        parameters: [header('X-Meta')],
        get: { parameters: [header('x-meta', { explode: true })] },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [header('X-Meta', { explode: true })],
        get: { parameters: [header('X-META')] },
        post: {},
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { method: 'get', before: { explode: true }, after: { explode: false } },
        { method: 'post', before: { explode: false }, after: { explode: true } },
      ],
    });
  });

  it('ignores reserved headers and compares alongside query parameters', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            header('Authorization'),
            header('Accept'),
            header('Content-Type'),
            header('X-Meta'),
            query('q'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            header('authorization', { explode: true }),
            header('accept', { explode: true }),
            header('content-type', { explode: true }),
            header('x-meta', { explode: true }),
            query('q'),
          ],
        },
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [{ header: 'x-meta' }],
    });
  });

  it('returns inconclusive for duplicates, references, nested properties and unsupported styles', () => {
    const unsupported = [
      [header('X-Meta'), header('x-meta')],
      [{ $ref: '#/components/parameters/Meta' }],
      [header('X-Meta', { properties: { nested: { type: 'object' } } })],
      [header('X-Meta', { style: 'form' })],
      [header('X-Meta', { properties: { values: { type: 'array', items: { type: 'string' } } } })],
    ];
    const valid = doc({ '/items': { get: { parameters: [header('X-Meta')] } } });
    for (const parameters of unsupported) {
      const candidate = doc({ '/items': { get: { parameters } } });
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_HEADER_OBJECT_SERIALIZATION_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('does not echo example values from unsupported schemas', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            header('X-Meta', {
              properties: { token: { type: 'string', example: 'private-value' } },
            }),
          ],
        },
      },
    });
    const after = doc({ '/items': { get: { parameters: [header('x-meta', { explode: true })] } } });
    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    const output = JSON.stringify(result);
    expect(output).not.toContain('private-value');
  });
});
