import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_CONST_VERSION,
  compareOpenApiResponseExampleConst,
} from '../src/openapi-response-example-const.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({ openapi, paths });
const prop = (type: string, extra: Record<string, unknown> = {}) => ({ type, ...extra });
const jsonResponse = (properties: Record<string, unknown>, examples?: Record<string, unknown>) => ({
  content: {
    'application/json': {
      schema: { type: 'object', properties },
      ...(examples ? { examples } : {}),
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleConst(before, after);
const finding = (path: string, method: string, exampleName: string, property: string) => ({
  code: 'invalid-response-example-const',
  path,
  method,
  status: '200',
  mediaType: 'application/json',
  exampleName,
  property,
  evidenceLevel: 'static_tool',
});
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_CONST_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response example const', () => {
  it('reports a changed constant for a retained, previously valid inline example', () => {
    const before = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { state: prop('string') },
              {
                sample: { value: { state: 'open' } },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': jsonResponse(
              { state: prop('string', { const: 'closed' }) },
              {
                sample: { value: { state: 'open' } },
              },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      finding('/orders', 'get', 'sample', 'state'),
    ]);
  });

  it('reports a changed example, while simultaneous repairs remain clean', () => {
    const base = (constant: string, value: string) =>
      doc({
        '/items': {
          get: {
            responses: {
              '200': jsonResponse(
                { kind: prop('string', { const: constant }) },
                {
                  named: { value: { kind: value } },
                },
              ),
            },
          },
        },
      });
    expect(compare(base('same', 'same'), base('same', 'other')).diagnostics).toEqual([
      finding('/items', 'get', 'named', 'kind'),
    ]);
    expect(compare(base('old', 'old'), base('new', 'new')).diagnostics).toEqual([]);
  });

  it('distinguishes absent fields, null, strings, booleans, and numbers without coercion', () => {
    const before = doc({
      '/values': {
        post: {
          responses: {
            '200': jsonResponse(
              {
                absent: prop('string'),
                nullable: prop('null'),
                text: prop('string'),
                flag: prop('boolean'),
                count: prop('integer'),
                ratio: prop('number'),
              },
              {
                sample: {
                  value: { nullable: null, text: 'yes', flag: true, count: 2, ratio: 1.5 },
                },
              },
            ),
          },
        },
      },
    });
    const after = doc({
      '/values': {
        post: {
          responses: {
            '200': jsonResponse(
              {
                absent: prop('string', { const: 'required' }),
                nullable: prop('null', { const: null }),
                text: prop('string', { const: 'yes' }),
                flag: prop('boolean', { const: false }),
                count: prop('integer', { const: 3 }),
                ratio: prop('number', { const: 2 }),
              },
              {
                sample: {
                  value: { nullable: null, text: 'yes', flag: true, count: 2, ratio: 1.5 },
                },
              },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      finding('/values', 'post', 'sample', 'count'),
      finding('/values', 'post', 'sample', 'flag'),
      finding('/values', 'post', 'sample', 'ratio'),
    ]);
  });

  it('matches operation coordinates and example names, not globally repeated names', () => {
    const make = (a: string, b: string) =>
      doc({
        '/a': {
          get: {
            responses: {
              '200': jsonResponse(
                { x: prop('string', { const: a }) },
                { same: { value: { x: 'before' } } },
              ),
            },
          },
        },
        '/b': {
          get: {
            responses: {
              '200': jsonResponse(
                { x: prop('string', { const: b }) },
                { same: { value: { x: 'before' } } },
              ),
            },
          },
        },
      });
    expect(compare(make('before', 'before'), make('after', 'after')).diagnostics).toEqual([
      finding('/a', 'get', 'same', 'x'),
      finding('/b', 'get', 'same', 'x'),
    ]);
    const renamed = doc({
      '/a': {
        get: {
          responses: {
            '200': jsonResponse(
              { x: prop('string', { const: 'after' }) },
              { renamed: { value: { x: 'before' } } },
            ),
          },
        },
      },
    });
    expect(compare(make('before', 'before'), renamed).diagnostics).toEqual([]);
  });

  it('ignores prior invalid values, absent examples, external examples and non-success responses', () => {
    const before = doc({
      '/x': {
        get: {
          responses: {
            '200': jsonResponse(
              { bad: prop('string', { const: 'old' }), optional: prop('string') },
              {
                sample: { value: { bad: 'already bad' } },
                external: { externalValue: 'https://example.invalid/x' },
              },
            ),
            '400': jsonResponse({ bad: prop('string') }, { sample: { value: { bad: 'old' } } }),
          },
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          responses: {
            '200': jsonResponse(
              { bad: prop('string', { const: 'new' }), optional: prop('string', { const: 'new' }) },
              {
                sample: { value: { bad: 'still bad', optional: 'new' } },
                external: { externalValue: 'https://example.invalid/y' },
              },
            ),
            '400': jsonResponse(
              { bad: prop('string', { const: 'new' }) },
              { sample: { value: { bad: 'old' } } },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for unsupported schemas and non-3.1 documents', () => {
    const before = doc({
      '/x': {
        get: {
          responses: {
            '200': jsonResponse({ x: prop('string') }, { sample: { value: { x: 'a' } } }),
          },
        },
      },
    });
    for (const schema of [
      { type: 'string', const: 'a', minLength: 1 },
      { type: 'string', const: { nested: true } },
      { type: 'string', const: 'a', oneOf: [{ type: 'string' }] },
      { $ref: '#/components/schemas/X' },
    ]) {
      const after = doc({
        '/x': {
          get: {
            responses: { '200': jsonResponse({ x: schema }, { sample: { value: { x: 'a' } } }) },
          },
        },
      });
      expect(compare(before, after)).toEqual(inconclusive);
    }
    expect(compare(before, { ...doc({}), openapi: '3.0.3' })).toEqual(inconclusive);
  });

  it('keeps diagnostics deterministic and bounded', () => {
    const before = doc({
      '/x': {
        get: {
          responses: {
            '200': jsonResponse(
              { b: prop('number'), a: prop('string') },
              { sample: { value: { b: 1, a: 'a' } } },
            ),
          },
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          responses: {
            '200': jsonResponse(
              { b: prop('number', { const: 2 }), a: prop('string', { const: 'b' }) },
              { sample: { value: { b: 1, a: 'a' } } },
            ),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      finding('/x', 'get', 'sample', 'a'),
      finding('/x', 'get', 'sample', 'b'),
    ]);
    expect(() => compare({ x: 'x'.repeat(513) }, doc({}))).toThrow('invalid or oversized input');
  });
});
