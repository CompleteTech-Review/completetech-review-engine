import { describe, expect, it } from 'vitest';
import {
  compareOpenApiResponseNoContent as compare,
  OPENAPI_RESPONSE_NO_CONTENT_VERSION,
} from '../src/openapi-response-no-content.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const operation = (responses: unknown) => ({ responses });
const get = (responses: unknown) => doc({ '/items': { get: operation(responses) } });
const json = { content: { 'application/json': {} } };
const empty = {
  validatorVersion: OPENAPI_RESPONSE_NO_CONTENT_VERSION,
  status: 'complete',
  diagnostics: [],
};
const inconclusive = { ...empty, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

describe('offline OpenAPI response no-content comparison', () => {
  it('reports one finding per newly nonempty 204 or 205 with only sorted media names', () => {
    const before = get({ '204': { description: 'Deleted' }, '205': { content: {} } });
    const after = {
      ...get({
        '205': json,
        '204': {
          headers: { ETag: { schema: { type: 'string' } } },
          content: {
            'Text/Plain': { example: 'sample body' },
            'Application/Problem+JSON': { schema: { type: 'object' } },
          },
        },
      }),
      openapi: '3.1.0',
    };
    const snapshot = structuredClone([before, after]);
    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'new-forbidden-response-content',
          path: '/items',
          method: 'get',
          status: '204',
          mediaTypes: ['application/problem+json', 'text/plain'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-forbidden-response-content',
          path: '/items',
          method: 'get',
          status: '205',
          mediaTypes: ['application/json'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect([before, after]).toEqual(snapshot);
  });

  it('separates HEAD from GET, including the edges of 2xx and overlapping 204/205 rules', () => {
    const both = (response: unknown) => {
      const responses = {
        '199': response,
        '200': response,
        '204': response,
        '205': response,
        '299': response,
        '300': response,
        '304': response,
        '404': response,
      };
      return doc({ '/items': { head: operation(responses), get: operation(responses) } });
    };
    expect(compare(both({}), both(json)).diagnostics).toMatchObject([
      { method: 'get', status: '204' },
      { method: 'get', status: '205' },
      { method: 'head', status: '200' },
      { method: 'head', status: '204' },
      { method: 'head', status: '205' },
      { method: 'head', status: '299' },
    ]);
  });

  it('ignores description, headers, empty content and ordinary successful GET bodies', () => {
    const metadata = {
      description: 'No body',
      headers: { 'Content-Type': { schema: { type: 'string' } } },
    };
    expect(
      compare(
        get({ '204': {}, '205': {} }),
        get({
          '200': json,
          '204': metadata,
          '205': { ...metadata, content: {} },
        }),
      ),
    ).toEqual(empty);
  });

  it('ignores existing conflicts even if media change, content removal and status removal', () => {
    const before = doc({
      '/a': {
        head: operation({ '200': json, '201': json, '202': json, '204': json, '205': json }),
      },
    });
    const after = doc({
      '/a': {
        head: operation({
          '200': json,
          '201': { content: { 'text/plain': {} } },
          '202': { content: { ...json.content, 'text/plain': {} } },
          '204': {},
        }),
      },
    });
    expect(compare(before, after)).toEqual(empty);
  });

  it('includes new statuses only on retained path/method pairs, independently of operationId', () => {
    const before = doc({
      '/items': { get: { operationId: 'old', responses: { '200': {} } } },
      '/gone': { head: operation({ '200': {} }) },
    });
    const after = doc({
      '/new': { get: { operationId: 'old', responses: { '204': json } } },
      '/items': {
        head: operation({ '200': json }),
        get: { operationId: 'new', responses: { '205': json } },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/items', method: 'get', status: '205' },
    ]);
  });

  it('orders paths, methods, statuses and media independently of insertion order', () => {
    const paths = (response: unknown) => ({
      '/z': { head: operation({ '200': response }) },
      '/a': {
        head: operation({ '205': response, '200': response }),
        post: operation({ '204': response }),
      },
    });
    const before = doc(paths({}));
    const after = paths({ content: { 'text/plain': {}, 'application/json': {} } });
    const result = compare(before, doc(after));
    expect(result.diagnostics).toMatchObject([
      { path: '/a', method: 'post', status: '204' },
      { path: '/a', method: 'head', status: '200' },
      { path: '/a', method: 'head', status: '205' },
      { path: '/z', method: 'head', status: '200' },
    ]);
    const reordered = paths({ content: { 'application/json': {}, 'text/plain': {} } });
    expect(
      compare(
        before,
        doc({
          '/a': { post: reordered['/a'].post, head: reordered['/a'].head },
          '/z': reordered['/z'],
        }),
      ),
    ).toEqual(result);
  });

  it('suppresses partial findings for defaults, ranges, invalid codes and unresolved references', () => {
    for (const unsupported of [
      { default: json },
      { '2XX': json },
      { '4XX': {} },
      { '20X': {} },
      { '600': {} },
      { '205': { $ref: '#/components/responses/Missing' } },
      {
        '205': { content: { 'text/plain': { schema: { $ref: '#/components/schemas/Missing' } } } },
      },
    ]) {
      expect(compare(get({ '204': {} }), get({ '204': json, ...unsupported }))).toEqual(
        inconclusive,
      );
      expect(compare(get({ '204': {}, ...unsupported }), get({ '204': json }))).toEqual(
        inconclusive,
      );
    }
  });

  it('rejects malformed documents, response maps and inline response objects on either side', () => {
    const valid = get({ '204': json });
    for (const invalid of [
      { openapi: '2.0', paths: {} },
      doc([]),
      doc({ '/a': { get: {} } }),
      get([]),
      get(null),
      ...[
        null,
        [],
        'bad',
        { description: false },
        { headers: [] },
        { links: null },
        { content: null },
        { content: [] },
        { content: { 'text/plain': null } },
        { content: { 'text/plain': { schema: [] } } },
        { content: { 'text/*': {} } },
        { content: { invalid: {} } },
        { content: { 'Text/Plain': {}, 'text/plain': {} } },
      ].map((response) => get({ '204': response })),
    ]) {
      expect(compare(invalid, valid)).toEqual(inconclusive);
      expect(compare(valid, invalid)).toEqual(inconclusive);
    }
  });

  it('accepts bounded dense arrays and rejects accessors without reading them', () => {
    const info = { ['x'.repeat(512)]: Array(1000).fill('y'.repeat(512)) };
    const valid = { ...get({ '204': {} }), info };
    expect(compare(valid, valid)).toEqual(empty);

    let accessed = false;
    const response = {
      get content() {
        accessed = true;
        return json.content;
      },
    };
    expect(() => compare(valid, get({ '204': response }))).toThrow(/^invalid or oversized input$/);
    expect(accessed).toBe(false);
  });

  it('bounds both whole inputs including ignored data before reporting anything', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    let deep: unknown = null;
    for (let i = 0; i < 13; i++) deep = [deep];
    for (const value of [
      cyclic,
      deep,
      undefined,
      Infinity,
      new Date(),
      Array(1),
      'x'.repeat(513),
      { ['x'.repeat(513)]: true },
      Array(1001).fill(null),
      Array(20).fill(Array(1000).fill(0)),
    ]) {
      const invalid = { ...doc({}), info: { value } };
      expect(() => compare(invalid, doc({}))).toThrow(/^invalid or oversized input$/);
      expect(() => compare(doc(null), invalid)).toThrow(/^invalid or oversized input$/);
    }
  });
});
