import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_EXAMPLE_CLOSURE_VERSION,
  compareOpenApiRequestExampleClosure as compare,
} from '../src/openapi-request-example-closure.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const operation = (content: unknown) => ({ requestBody: { content }, responses: {} });
const closed = {
  type: 'object',
  properties: { id: { type: 'integer' } },
  additionalProperties: false,
};
const media = (value: unknown, schema: unknown = closed) => ({
  schema,
  examples: { sample: { value } },
});
const request = (json: unknown) =>
  doc({ '/orders': { post: operation({ 'application/json': json }) } });
const finding = (property: string, exampleName = 'sample') => ({
  code: 'rejected-request-example-property',
  path: '/orders',
  method: 'post',
  mediaType: 'application/json',
  exampleName,
  property,
  evidenceLevel: 'static_tool',
});
const complete = {
  validatorVersion: OPENAPI_REQUEST_EXAMPLE_CLOSURE_VERSION,
  status: 'complete',
  diagnostics: [],
};
const inconclusive = {
  ...complete,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request example closure', () => {
  it('reports only newly rejected keys even when a sibling was already invalid', () => {
    const before = request(media({ id: 1, legacy: null }));
    const after = request({
      schema: closed,
      examples: {
        sample: {
          summary: 'private summary',
          description: 'private description',
          value: { id: 2, legacy: 'changed', extra: null, data: { nested: 'private payload' } },
        },
      },
    });
    expect(compare(before, after)).toStrictEqual({
      ...complete,
      diagnostics: [finding('data'), finding('extra')],
    });
    expect(compare(after, before)).toStrictEqual(complete);
    expect(compare(after, after)).toStrictEqual(complete);
  });

  it('reports the loss of a declaration even for a retained null value', () => {
    const before = request(media({ id: null, gone: false }));
    const after = request(media({ id: null }, { ...closed, properties: {} }));
    expect(compare(before, after).diagnostics).toEqual([finding('id')]);
  });

  it('reports closing an open schema and ignores open or reopened schemas', () => {
    const value = { id: 1, extra: 0 };
    const restricted = request(media(value));
    for (const schema of [
      { type: 'object', properties: closed.properties },
      { ...closed, additionalProperties: true },
    ]) {
      const open = request(media(value, schema));
      expect(compare(open, restricted).diagnostics).toEqual([finding('extra')]);
      expect(compare(restricted, open)).toEqual(complete);
      expect(compare(request(media({})), open)).toEqual(complete);
    }
  });

  it('tracks the same key independently in retained, new and already-invalid examples', () => {
    const invalid = { value: { extra: null } };
    const before = request({
      schema: closed,
      examples: { existing: invalid, retained: { value: {} } },
    });
    const examples = { retained: invalid, added: invalid, existing: invalid };
    const after = request({ schema: closed, examples });
    expect(compare(before, after).diagnostics).toEqual([finding('extra', 'retained')]);
    const declared = { ...closed, properties: { extra: {} } };
    expect(compare(before, request({ schema: declared, examples }))).toEqual(complete);
  });

  it('keeps punctuation, prototype names and overlapping example and property names distinct', () => {
    const before = request({
      schema: closed,
      examples: { 'a:b': { value: {} }, a: { value: { 'b:c': 1 } }, ['__proto__']: { value: {} } },
    });
    const after = request({
      schema: closed,
      examples: {
        'a:b': { value: { c: null, 'x./~': 1 } },
        a: { value: { 'b:c': null, constructor: false } },
        ['__proto__']: { value: { ['__proto__']: 0 } },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      finding('__proto__', '__proto__'),
      finding('constructor', 'a'),
      finding('c', 'a:b'),
      finding('x./~', 'a:b'),
    ]);
  });

  it('matches only retained paths, methods, JSON media types and exact named inline examples', () => {
    const prior = operation({ 'application/json': media({}) });
    const changed = operation({ 'application/json': media({ extra: 1 }) });
    const before = doc({ '/orders': { post: prior } });
    for (const after of [
      doc({ '/other': { post: changed } }),
      doc({ '/orders': { put: changed } }),
      doc({ '/orders': { post: {} } }),
      doc({
        '/orders': { post: operation({ 'application/vnd.order+json': media({ extra: 1 }) }) },
      }),
      request({ schema: closed, examples: { Sample: { value: { extra: 1 } } } }),
      request({ schema: closed, example: { extra: 1 } }),
      request({ schema: closed, examples: { sample: { externalValue: 'order.json' } } }),
    ]) {
      expect(compare(before, after)).toEqual(complete);
      expect(compare(after, before)).toEqual(complete);
    }
  });

  it('sorts independently of input order and operation IDs without mutating either document', () => {
    const makeDoc = (value: unknown, operationId: string) => {
      const op = {
        ...operation({
          'application/vnd.order+json': media(value),
          'text/plain': media(value),
          [operationId === 'old' ? 'Application/JSON' : 'application/json']: media(value),
        }),
        operationId,
      };
      return doc({ '/z': { post: op }, '/a': { put: op, patch: op } });
    };
    const before = { ...makeDoc({}, 'old'), openapi: '3.0.3' };
    const after = makeDoc({ extra: 1 }, 'new');
    const snapshot = structuredClone([before, after]);
    const expected = [
      ['/a', 'patch'],
      ['/a', 'put'],
      ['/z', 'post'],
    ].flatMap(([path, method]) =>
      ['application/json', 'application/vnd.order+json'].map((mediaType) => ({
        ...finding('extra'),
        path,
        method,
        mediaType,
      })),
    );
    expect(compare(before, after).diagnostics).toEqual(expected);
    expect([before, after]).toEqual(snapshot);
  });

  it('suppresses all findings for unsupported schemas on either side', () => {
    const valid = request(media({}));
    for (const keyword of [
      { $ref: '#/components/schemas/Order' },
      { patternProperties: { '^x': {} } },
      { allOf: [{}] },
      { oneOf: [{}] },
      { anyOf: [{}] },
      { not: {} },
    ]) {
      for (const schema of [
        { ...closed, ...keyword },
        { ...closed, properties: { id: keyword } },
      ]) {
        const unsupported = request(media({ extra: 1 }, schema));
        expect(compare(valid, unsupported)).toEqual(inconclusive);
        expect(compare(unsupported, valid)).toEqual(inconclusive);
      }
    }
  });

  it('refuses ambiguous media, malformed declarations and references without partial results', () => {
    const valid = request(media({}));
    const extra = media({ extra: 1 });
    for (const candidate of [
      doc({ '/orders': { post: { requestBody: { $ref: '#/components/requestBodies/Order' } } } }),
      doc({
        '/orders': { post: operation({ 'application/json': extra, 'APPLICATION/JSON': extra }) },
      }),
      request({
        schema: closed,
        examples: { ...extra.examples, other: { $ref: '#/components/examples/Other' } },
      }),
      request(media({}, { ...closed, additionalProperties: {} })),
      request(media({}, { ...closed, properties: [] })),
      request(media({}, { ...closed, required: ['id', 'id'] })),
      request(media([])),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
    }
  });

  it('bounds both entire documents including ignored data and rejects non-JSON graphs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const valid = request(media({}));
    let deep: unknown = null;
    for (let i = 0; i < 17; i++) deep = [deep];
    for (const ignored of [
      cyclic,
      deep,
      Infinity,
      new Date(),
      Object.defineProperty({}, 'value', {
        enumerable: true,
        get() {
          throw new Error('accessor invoked');
        },
      }),
      Array(2),
      'x'.repeat(513),
      { ['x'.repeat(513)]: true },
      Array(1001).fill(null),
      Array(20).fill(Array(1000).fill(0)),
    ]) {
      const invalid = { ...valid, info: { ignored } };
      expect(() => compare(valid, invalid)).toThrow(/^invalid or oversized input$/);
      expect(() => compare(invalid, valid)).toThrow(/^invalid or oversized input$/);
    }
  });
});
