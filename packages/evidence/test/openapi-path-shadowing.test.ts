import { describe, expect, it } from 'vitest';
import { compareOpenApiPathShadowing as compare } from '../src/openapi-path-shadowing.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const get = { get: {} };
const pets = { '/pets/{id}': get };
const added = { ...pets, '/pets/me': get };
const complete = { validatorVersion: '1.0.0', status: 'complete', diagnostics: [] };
const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI path shadowing', () => {
  it('gives the concrete witness and method availability for each retained operation', () => {
    const templatePath = '/orgs/{org}/repos/{repo.id}';
    const literalPath = '/orgs/Acme/repos/cli-v2.0_~';
    const parameters = [
      { in: 'path', name: 'org', required: true, schema: { type: 'string' } },
      { in: 'path', name: 'repo.id', required: true },
    ];
    const before = doc({ [templatePath]: { parameters, post: {}, get: { operationId: 'read' } } });
    const after = {
      openapi: '3.1.0',
      info: { title: 'Example' },
      paths: {
        [literalPath]: { get: { responses: {} }, delete: {} },
        [templatePath]: { post: {}, get: { parameters, operationId: 'renamed' } },
      },
    };
    const overlap = {
      code: 'path-shadowed',
      templatePath,
      literalPath,
      evidenceLevel: 'static_tool',
    };
    expect(compare(before, after)).toEqual({
      ...complete,
      diagnostics: [
        { ...overlap, method: 'get', literalMethod: 'present' },
        { ...overlap, method: 'post', literalMethod: 'missing' },
      ],
    });
  });

  it('uses explicit methods only, even for HEAD, OPTIONS and empty path items', () => {
    const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
    const paths = { '/{key}': Object.fromEntries(methods.map((method) => [method, {}])) };
    for (const item of [{}, get]) {
      expect(compare(doc(paths), doc({ ...paths, '/key': item })).diagnostics).toEqual(
        methods.map((method) => ({
          code: 'path-shadowed',
          method,
          templatePath: '/{key}',
          literalPath: '/key',
          literalMethod: Object.hasOwn(item, method) ? 'present' : 'missing',
          evidenceLevel: 'static_tool',
        })),
      );
    }
  });

  it('keeps case, segment boundaries, literal punctuation and trailing slashes significant', () => {
    const paths = { '/v1.0/pets/{pet}/': get, '/v1.0/owners/{owner}': get, '/': get };
    const disjoint = {
      '/v1.0/Pets/me/': get,
      '/v1x0/pets/me/': get,
      '/v1.0/pets/me': get,
      '/v1.0/pets/': get,
      '/v1.0/pets/me/more/': get,
      '/v1.0/owners/me/': get,
      '/v1.0/owners/': get,
    };
    expect(compare(doc(paths), doc({ ...paths, ...disjoint }))).toEqual(complete);
    expect(compare(doc(paths), doc({ ...paths, '/v1.0/pets/ME/': get }))).toMatchObject({
      status: 'complete',
      diagnostics: [{ templatePath: '/v1.0/pets/{pet}/', literalPath: '/v1.0/pets/ME/' }],
    });
    expect(compare(doc({ '/{id}': get }), doc({ '/{id}': get, '/': get }))).toEqual(complete);
  });

  it('ignores existing literals even when their methods change, and ignores removed literals', () => {
    const before = doc({ ...pets, '/pets/me': { post: {} }, '/pets/old': {} });
    expect(compare(before, doc(added))).toEqual(complete);
    expect(compare(doc(added), doc(added))).toEqual(complete);
  });

  it('requires the same template and method in both inventories', () => {
    expect(compare(doc({}), doc(added))).toEqual(complete);
    expect(compare(doc(pets), doc({ '/pets/me': get }))).toEqual(complete);
    expect(compare(doc(pets), doc({ '/pets/{id}': { post: {} }, '/pets/me': get }))).toEqual(
      complete,
    );
    expect(compare(doc(pets), doc({ '/pets/{pet}': get, '/pets/me': get }))).toEqual(complete);
  });

  it('separates retained methods from additions and removals on the same template', () => {
    const before = doc({ '/{id}': { get: {}, post: {} }, '/{id}/': { patch: {} } });
    const after = doc({
      '/{id}': { get: {}, delete: {} },
      '/{id}/': { patch: {} },
      '/me': { post: {}, delete: {} },
      '/me/': { patch: {} },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        { templatePath: '/{id}', literalPath: '/me', method: 'get', literalMethod: 'missing' },
        { templatePath: '/{id}/', literalPath: '/me/', method: 'patch', literalMethod: 'present' },
      ],
    });
  });

  it('orders all witnesses by literal path and method independently of document order without mutation', () => {
    const paths = { ...pets, '/users/{id}': { post: {}, get: {} } };
    const more = { '/users/me': get, '/pets/z': get, '/pets/A': get, ...paths };
    const before = doc(paths);
    const after = doc(more);
    const snapshot = structuredClone([before, after]);
    const result = compare(before, after);
    expect(result.diagnostics).toMatchObject([
      { literalPath: '/pets/A', method: 'get' },
      { literalPath: '/pets/z', method: 'get' },
      { literalPath: '/users/me', method: 'get' },
      { literalPath: '/users/me', method: 'post' },
    ]);
    const reverse = (items: object) => doc(Object.fromEntries(Object.entries(items).reverse()));
    expect(
      compare(reverse(paths), reverse({ ...more, '/users/{id}': { get: {}, post: {} } })),
    ).toEqual(result);
    expect([before, after]).toEqual(snapshot);
  });

  it('refuses equivalent or crossing templates in either inventory without partial diagnostics', () => {
    for (const ambiguous of [
      { '/pets/{name}': get },
      { '/{group}/me': { post: {} } },
      { '/x/{id}/details': get, '/x/current/{section}': get },
    ]) {
      expect(compare(doc({ ...pets, ...ambiguous }), doc(added))).toEqual(inconclusive);
      expect(compare(doc(pets), doc({ ...added, ...ambiguous }))).toEqual(inconclusive);
    }
  });

  it.each([
    'relative',
    '//',
    '/a//b',
    '/.',
    '/a/../b',
    '/a%2Fb',
    '/%41',
    '/a?b',
    '/a#b',
    '/a b',
    '/a\\b',
    '/café',
    '/{}',
    '/{id',
    '/x}',
    '/{id}.json',
    '/x{id}',
    '/{a}{b}',
    '/{+id}',
    '/{id}/{id}',
    '/{id:[0-9]+}',
  ])('refuses unsupported path %s', (path) => {
    expect(compare(doc(pets), doc({ ...added, [path]: get }))).toEqual(inconclusive);
    expect(compare(doc({ ...pets, [path]: get }), doc(added))).toEqual(inconclusive);
  });

  it('suppresses all overlaps for unresolved references or malformed inventories on either side', () => {
    for (const item of [
      { $ref: '#/paths/other', get: {} },
      { $ref: 'other.json#/paths/other' },
      { parameters: [{ $ref: '#/components/parameters/Id' }] },
      { get: { $ref: '#/other' } },
      { GET: {} },
      { get: [] },
      { get: { responses: false } },
      { get: { operationId: 42 } },
      { get: { parameters: [{ name: 'id', in: 'path', required: false }] } },
      null,
    ]) {
      expect(compare(doc(pets), doc({ ...added, '/z': item }))).toEqual(inconclusive);
      expect(compare(doc({ ...pets, '/z': item }), doc(added))).toEqual(inconclusive);
    }
    for (const invalid of [
      null,
      {},
      doc([]),
      { openapi: '2.0', paths: added },
      { ...doc(added), extra: 'ignored?' },
    ]) {
      expect(compare(doc(pets), invalid)).toEqual(inconclusive);
    }
  });

  it('rejects accessor properties without reading them', () => {
    let reads = 0;
    const item = {
      get get() {
        reads++;
        return {};
      },
    };
    expect(() => compare(doc(pets), doc({ ...pets, '/pets/me': item }))).toThrow(
      /^invalid or oversized input$/,
    );
    expect(reads).toBe(0);
  });

  it('bounds ignored and unsupported data before comparison and rejects non-JSON graphs', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    let deep: unknown = null;
    for (let i = 0; i < 12; i++) deep = [deep];
    const wide = Array.from({ length: 1001 }, (_, i) => i);
    const invalid = [
      cycle,
      deep,
      wide,
      Object.fromEntries(wide.map((i) => [i, true])),
      Array(20).fill(wide.slice(1)),
      'x'.repeat(513),
      { ['k'.repeat(513)]: null },
      new Date(),
      NaN,
      Infinity,
      undefined,
      1n,
      Array(2),
      Object.assign(Array(1), { extra: 1 }),
    ];
    for (const value of invalid) {
      const bad = { ...doc(added), info: { value } };
      expect(() => compare(doc(pets), bad)).toThrow(/^invalid or oversized input$/);
      expect(() => compare({ unsupported: value }, null)).toThrow(/^invalid or oversized input$/);
    }
    expect(
      compare(doc(pets), { ...doc(pets), info: { text: 'x'.repeat(512), list: wide.slice(1) } }),
    ).toEqual(complete);
  });
});
