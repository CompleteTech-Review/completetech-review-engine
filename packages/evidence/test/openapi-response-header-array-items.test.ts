import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_ARRAY_ITEMS_VERSION,
  compareOpenApiResponseHeaderArrayItems as compare,
} from '../src/openapi-response-header-array-items.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const operation = (responses: unknown) => ({ operationId: 'list', responses });
const response = (headers: unknown) => ({ description: 'OK', headers });
const withHeaders = (headers: unknown) =>
  doc({ '/orders': { get: operation({ '200': response(headers) }) } });
const array = (values?: string[]) => ({
  schema: { type: 'array', items: { type: 'string', ...(values && { enum: values }) } },
});
const single = (header: unknown) => withHeaders({ 'X-States': header });
const old = array(['open', 'held']);
const wider = array(['held', 'new', 'open']);
const version = OPENAPI_RESPONSE_HEADER_ARRAY_ITEMS_VERSION;
const clean = { validatorVersion: version, status: 'complete', diagnostics: [] };
const inconclusive = {
  validatorVersion: version,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};
const identity = {
  path: '/orders',
  method: 'get',
  status: '200',
  header: 'x-states',
  beforeCount: 2,
  evidenceLevel: 'static_tool',
};

describe('OpenAPI response header array item enums', () => {
  it('folds only the header name, normalizes defaults and reports exact additions even on replacement', () => {
    const before = single({ ...old, example: ['private sample'] });
    const after = {
      ...withHeaders({
        'x-STATES': {
          style: 'simple',
          explode: false,
          schema: {
            type: 'array',
            items: { type: 'string', enum: ['pending', 'Open'], example: 'private item' },
          },
          examples: { sample: { value: ['private example'] } },
        },
      }),
      openapi: '3.1.0',
    };
    const snapshot = structuredClone([before, after]);
    expect(compare(before, after)).toEqual({
      validatorVersion: version,
      status: 'complete',
      diagnostics: [
        {
          ...identity,
          code: 'expanded-response-header-array-item-enum',
          afterCount: 2,
          addedCount: 2,
          addedValues: ['Open', 'pending'],
        },
      ],
    });
    expect([before, after]).toEqual(snapshot);
  });

  it('distinguishes loss of the enum from growth and compares the same name per exact status', () => {
    const statuses = (ok: unknown, conflict: unknown) =>
      doc({
        '/orders': {
          get: operation({
            '409': response({ 'x-states': conflict }),
            '200': response({ 'X-States': ok }),
          }),
        },
      });
    const before = statuses(old, array(['new']));
    const after = statuses(array(), wider);
    expect(compare(before, after)).toEqual({
      ...clean,
      diagnostics: [
        { ...identity, code: 'removed-response-header-array-item-enum' },
        {
          ...identity,
          status: '409',
          code: 'expanded-response-header-array-item-enum',
          beforeCount: 1,
          afterCount: 3,
          addedCount: 2,
          addedValues: ['held', 'open'],
        },
      ],
    });
    expect(compare(after, before)).toEqual(clean);
  });

  it('ignores reordered, unchanged, narrowed and previously open sets', () => {
    for (const next of [old, array(['held', 'open']), array(['held'])]) {
      expect(compare(single(old), withHeaders({ 'x-states': next }))).toEqual(clean);
    }
    expect(compare(single(array()), single(array()))).toEqual(clean);
  });

  it('compares stable explicit explode settings independently of operationId', () => {
    const before = doc({
      '/orders': {
        get: { responses: { '200': response({ 'X-States': { ...old, explode: true } }) } },
      },
    });
    const after = single({ ...wider, style: 'simple', explode: true });
    expect(compare(before, after)).toEqual({
      ...clean,
      diagnostics: [
        {
          ...identity,
          code: 'expanded-response-header-array-item-enum',
          afterCount: 3,
          addedCount: 1,
          addedValues: ['new'],
        },
      ],
    });
  });

  it('never pairs added or removed headers, statuses, methods or paths by operationId', () => {
    const current = operation({ '200': response({ 'X-States': wider }) });
    for (const after of [
      withHeaders({ 'X-Other': wider }),
      doc({ '/orders': { get: operation({ '201': response({ 'X-States': wider }) }) } }),
      doc({ '/orders': { post: current } }),
      doc({ '/Orders': { get: current } }),
      doc({ '/orders': { get: operation({ '200': {} }) } }),
    ]) {
      expect(compare(single(old), after)).toEqual(clean);
    }
  });

  it('keeps body arrays, Content-Type and primitive siblings out of header array diagnostics', () => {
    const mixed = (target: unknown, other: unknown, type: string) =>
      doc({
        '/orders': {
          get: operation({
            '200': {
              content: { 'application/json': other },
              headers: {
                'Content-Type': other,
                'X-Scalar': { schema: { type } },
                'X-States': target,
              },
            },
          }),
        },
      });
    const before = mixed(old, old, 'integer');
    expect(compare(before, mixed(old, wider, 'string'))).toEqual(clean);
    expect(compare(before, mixed(wider, wider, 'boolean'))).toEqual(
      compare(single(old), single(wider)),
    );
  });

  it('suppresses every finding for ambiguous names, changed serialization or incompatible shapes', () => {
    const base = withHeaders({ A: old, Z: old });
    for (const fields of [
      { Z: old, z: old },
      { Z: old, z: { schema: { type: 'number' } } },
      { Z: { ...wider, style: 'form' } },
      { Z: { ...wider, explode: true } },
      { Z: { ...wider, explode: 'false' } },
      { Z: { schema: { type: 'string' } } },
      { Z: { content: { 'text/plain': wider } } },
    ]) {
      const next = withHeaders({ A: wider, ...fields });
      expect(compare(base, next)).toEqual(inconclusive);
      expect(compare(next, base)).toEqual(inconclusive);
    }
  });

  it('requires explicit inline arrays, string items and nonempty unique string enums', () => {
    const ref = { $ref: '#/components/schemas/States' };
    const invalid = [
      ref,
      { ...old, ...ref },
      { schema: ref },
      {},
      { ...old, content: {} },
      { schema: { type: 'array' } },
      { schema: { items: old.schema.items } },
      { schema: { ...old.schema, oneOf: [] } },
      { schema: { ...old.schema, prefixItems: [] } },
      { schema: { ...old.schema, enum: [['open']] } },
      ...[
        ref,
        [old.schema.items],
        { enum: ['open'] },
        { type: 'number', enum: [1] },
        { type: 'string', ...ref },
        { type: 'string', pattern: 'abc' },
        ...[[], ['a', 'a'], ['a', 1], [null], 'open', null].map((values) => ({
          type: 'string',
          enum: values,
        })),
      ].map((items) => ({ schema: { type: 'array', items } })),
    ];
    for (const header of invalid) {
      expect(compare(single(old), single(header))).toEqual(inconclusive);
      expect(compare(single(header), single(wider))).toEqual(inconclusive);
    }
  });

  it('rejects unsupported documents, references and non-exact status keys on either side', () => {
    const ref = { $ref: '#/components/responses/Result' };
    const valid = single(old);
    for (const invalid of [
      { ...valid, openapi: '2.0.0' },
      doc({ '/orders': ref }),
      doc({ '/orders': { get: ref } }),
      doc({ '/orders': { get: operation({ '200': ref }) } }),
      withHeaders({ 'bad name': old }),
      ...['default', '2XX', '600', '20'].map((key) =>
        doc({ '/orders': { get: operation({ [key]: {} }) } }),
      ),
    ]) {
      expect(compare(valid, invalid)).toEqual(inconclusive);
      expect(compare(invalid, valid)).toEqual(inconclusive);
    }
  });

  it('orders by path, method, status and folded name independently of document order', () => {
    const build = (value: unknown) => {
      const result = response({ 'X-z': value, 'x-A': value });
      const get = { responses: { '200': result } };
      return doc({ '/z': { get }, '/a': { post: { responses: { '400': result } }, get } });
    };
    expect(
      compare(build(old), build(wider)).diagnostics.map((d) =>
        d.code === 'inconclusive' ? d.code : [d.path, d.method, d.status, d.header],
      ),
    ).toEqual([
      ['/a', 'get', '200', 'x-a'],
      ['/a', 'get', '200', 'x-z'],
      ['/a', 'post', '400', 'x-a'],
      ['/a', 'post', '400', 'x-z'],
      ['/z', 'get', '200', 'x-a'],
      ['/z', 'get', '200', 'x-z'],
    ]);
  });

  it('bounds sorted additions and diagnostics without undercounting', () => {
    const values = Array.from({ length: 101 }, (_, i) => String(i).padStart(3, '0'));
    const result = compare(single(old), single(array([...values].reverse())));
    expect(result.diagnostics).toMatchObject([
      {
        addedCount: 101,
        addedValues: values.slice(0, 100),
        valuesTruncated: true,
      },
    ]);
    const many = (header: unknown) =>
      withHeaders(
        Object.fromEntries(
          Array.from({ length: 201 }, (_, i) => ['X-' + String(i).padStart(3, '0'), header]),
        ),
      );
    const capped = compare(many(old), many(wider));
    expect(capped).toMatchObject({ status: 'complete', truncated: true });
    expect(capped.diagnostics).toHaveLength(200);
    expect(capped.diagnostics.at(-1)).toMatchObject({ header: 'x-199' });
  });

  it('applies JSON limits even to ignored examples and to the other side of unsupported input', () => {
    const accessor = Object.defineProperty({}, 'field', {
      enumerable: true,
      get() {
        throw new Error('must not read example');
      },
    });
    const cycle: unknown[] = [];
    cycle.push(cycle);
    for (const example of [
      cycle,
      accessor,
      Object.assign(new Array(1), { extra: true }),
      Infinity,
      undefined,
      new Date(),
      new Array(1),
      'x'.repeat(513),
      { ['x'.repeat(513)]: 0 },
      Array(1001).fill(1),
      Array(21).fill(Array(1000).fill(1)),
      Array.from({ length: 17 }).reduce<unknown>((child) => [child], null),
    ]) {
      const bad = single({ ...old, example });
      expect(() => compare(bad, null)).toThrow(/^invalid or oversized input$/);
      expect(() => compare(null, bad)).toThrow(/^invalid or oversized input$/);
    }
  });
});
