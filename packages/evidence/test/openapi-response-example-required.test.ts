import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_REQUIRED_VERSION,
  compareOpenApiResponseExampleRequired as compare,
} from '../src/openapi-response-example-required.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const schema = (required: string[] = ['id'], properties: unknown = { id: { type: 'string' } }) => ({
  type: 'object',
  properties,
  required,
});
const response = (
  examples: unknown,
  shape: unknown = schema(),
  mediaType = 'application/json',
) => ({
  content: { [mediaType]: { schema: shape, examples } },
});
const sample = (value: unknown, shape = schema(), mediaType?: string) =>
  response({ main: { value } }, shape, mediaType);
const orders = (entry: unknown) => doc({ '/orders': { get: { responses: { '200': entry } } } });
const finding = {
  code: 'missing-required-response-example-property',
  path: '/orders',
  method: 'get',
  status: '200',
  mediaType: 'application/json',
  exampleName: 'main',
  property: 'id',
  evidenceLevel: 'static_tool',
};
const complete = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_REQUIRED_VERSION,
  status: 'complete',
  diagnostics: [],
};
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_EXAMPLE_REQUIRED_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI required response example properties', () => {
  it('reports a dropped property without copying sample contents or metadata', () => {
    const before = orders(sample({ id: 'previous value' }, schema(), 'Application/JSON'));
    const after = orders(
      response({
        main: {
          summary: 'sample summary',
          description: 'sample description',
          value: { note: 'current value' },
        },
      }),
    );
    expect(compare(before, after)).toStrictEqual({ ...complete, diagnostics: [finding] });
    expect(compare(after, before)).toEqual(complete);
  });

  it('reports new requirements even on an already invalid example, only once per new omission', () => {
    const properties = { id: {}, old: {}, optional: {} };
    const before = orders(sample({}, schema(['old'], properties)));
    const after = {
      ...orders(
        sample({}, schema(['old', 'new', 'id'], { ...properties, new: { readOnly: true } })),
      ),
      openapi: '3.1.0',
    };
    expect(compare(before, before)).toEqual(complete);
    expect(compare(before, after)).toEqual({
      ...complete,
      diagnostics: [finding, { ...finding, property: 'new' }],
    });
    expect(compare(after, before)).toEqual(complete);
  });

  it('checks own keys, including falsy values and names inherited from Object.prototype', () => {
    const values = {
      flag: false,
      count: 0,
      text: '',
      nothing: null,
      constructor: '',
      ['__proto__']: 0,
    };
    const names = Object.keys(values);
    const properties = Object.fromEntries(names.map((name) => [name, {}]));
    const required = schema(names, properties);
    const present = orders(sample(values, required));
    expect(compare(orders(sample({}, schema([], properties))), present)).toEqual(complete);
    expect(compare(present, orders(sample({}, required))).diagnostics).toEqual(
      [...names].sort().map((property) => ({ ...finding, property })),
    );
  });

  it('excludes write-only requirements separately in each revision', () => {
    const shape = (writeOnly: boolean) =>
      schema(['id', 'input'], {
        id: { type: 'string', writeOnly },
        input: { writeOnly: true },
      });
    const before = orders(sample({ input: 'ignored' }, shape(true)));
    const after = orders(sample({}, shape(false)));
    expect(compare(before, after).diagnostics).toEqual([finding]);
    expect(compare(orders(sample({ id: 'ok' }, shape(false))), before)).toEqual(complete);
  });

  it('isolates identical names by path, method and success status and ignores other media', () => {
    const ok = sample({ id: 'ok' });
    const missing = sample({});
    const before = doc({
      '/other': { get: { responses: { '200': missing } } },
      '/orders': {
        post: { responses: { '200': missing, '201': ok } },
        get: { responses: { '200': ok, '201': missing, '202': ok, '400': ok } },
      },
    });
    const after = doc({
      '/orders': {
        get: {
          responses: {
            '200': missing,
            '201': missing,
            '202': sample({}, schema(), 'text/plain'),
            '203': missing,
            '400': missing,
          },
        },
        post: { responses: { '200': missing, '201': missing } },
      },
      '/other': { get: { responses: { '200': missing } } },
      '/added': { get: { responses: { '200': missing } } },
    });
    expect(compare(before, after)).toEqual({
      ...complete,
      diagnostics: [finding, { ...finding, method: 'post', status: '201' }],
    });
  });

  it('skips unavailable, renamed, new and removed names without following references', () => {
    const inline = { value: { id: 'ok' } };
    const missing = { value: {} };
    const external = { externalValue: 'https://example.invalid/order.json' };
    const ref = { $ref: '#/components/examples/Order' };
    const before = orders(
      response({ main: inline, old: inline, a: external, b: inline, c: ref, d: inline, e: {} }),
    );
    const after = orders(
      response({
        main: missing,
        renamed: missing,
        a: missing,
        b: external,
        c: missing,
        d: ref,
        e: missing,
      }),
    );
    expect(compare(before, after)).toEqual({ ...complete, diagnostics: [finding] });
    expect(
      compare(
        before,
        orders({ content: { 'application/json': { schema: schema(), example: {} } } }),
      ),
    ).toEqual(complete);
  });

  it('suppresses all findings for unsupported or ambiguous schemas on either side', () => {
    const withSecond = (first: unknown, shape: unknown) =>
      doc({
        '/orders': {
          get: { responses: { '200': first, '201': response({ main: { value: {} } }, shape) } },
        },
      });
    const present = sample({ id: 'ok' });
    const missing = sample({});
    for (const unsupported of [
      { type: 'object', properties: { id: {} } },
      schema(['id', 'id']),
      schema(['unlisted']),
      { ...schema(), required: [1] },
      { ...schema(), allOf: [] },
      { ...schema(), oneOf: [] },
      { ...schema(), $ref: '#/components/schemas/Order' },
      schema(['id'], { id: { anyOf: [] } }),
      schema(['id'], { id: { not: {} } }),
      schema(['id'], { id: { $ref: '#/components/schemas/Id' } }),
      schema(['id'], { id: { type: 'object', properties: {} } }),
      schema(['id'], { id: { type: 'array' } }),
      schema(['id'], { id: { writeOnly: 'true' } }),
    ]) {
      expect(compare(withSecond(present, unsupported), withSecond(missing, schema()))).toEqual(
        inconclusive,
      );
      expect(compare(withSecond(present, schema()), withSecond(missing, unsupported))).toEqual(
        inconclusive,
      );
    }
  });

  it('rejects ambiguous media, unsupported statuses and non-flat examples', () => {
    const valid = orders(sample({ id: 'ok' }));
    for (const invalid of [
      orders({
        content: { ...sample({}).content, ...sample({}, schema(), 'APPLICATION/json').content },
      }),
      orders(sample({}, schema(), 'application/*')),
      orders(sample(null)),
      orders(sample([])),
      orders(sample({ nested: {} })),
      doc({ '/orders': { get: { responses: { '2XX': sample({}) } } } }),
    ])
      expect(compare(valid, invalid)).toEqual(inconclusive);
  });

  it('orders diagnostics by coordinates without mutating either revision', () => {
    const shape = schema(['z', 'a'], { z: {}, a: {} });
    const paths = (value: unknown) => {
      const get = { responses: { '200': response({ z: { value }, a: { value } }, shape) } };
      return doc({ '/z': { get }, '/a': { put: get, delete: get } });
    };
    const before = paths({ z: 1, a: 1 });
    const after = paths({});
    const snapshot = structuredClone([before, after]);
    const result = compare(before, after);
    expect(result.diagnostics).toEqual(
      [
        ['/a', 'delete'],
        ['/a', 'put'],
        ['/z', 'get'],
      ].flatMap(([path, method]) =>
        ['a', 'z'].flatMap((exampleName) =>
          ['a', 'z'].map((property) => ({ ...finding, path, method, exampleName, property })),
        ),
      ),
    );
    expect([before, after]).toEqual(snapshot);
  });

  it('caps expansion across required names and examples in deterministic order', () => {
    const names = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0'));
    const properties = Object.fromEntries(names.map((name) => [name, {}]));
    const examples = { z: { value: {} }, b: { value: {} }, a: { value: {} } };
    const before = orders(response(examples, schema([], properties)));
    const after = orders(response(examples, schema(names, properties)));
    const result = compare(before, after);
    expect(result.truncated).toBe(true);
    expect(result.diagnostics).toHaveLength(200);
    expect(result.diagnostics.at(-1)).toEqual({ ...finding, exampleName: 'b', property: '99' });
  });

  it('bounds both inputs including ignored sections with a fixed error', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const deep = Array.from({ length: 17 }).reduce<unknown>((value) => [value], null);
    for (const ignored of [
      cycle,
      deep,
      NaN,
      undefined,
      new Date(),
      new Array(2),
      'x'.repeat(513),
      { ['x'.repeat(513)]: 1 },
      Array(1001).fill(0),
      Array(20).fill(Array(1000).fill(0)),
    ]) {
      const invalid = { ...doc({}), info: { ignored } };
      expect(() => compare(invalid, doc({}))).toThrow(/^invalid or oversized input$/);
      expect(() => compare(doc({}), invalid)).toThrow(/^invalid or oversized input$/);
    }
  });
});
