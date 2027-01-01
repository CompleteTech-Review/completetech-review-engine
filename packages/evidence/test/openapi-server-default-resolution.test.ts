import { describe, expect, it } from 'vitest';
import {
  compareOpenApiServerDefaultResolution as compare,
  OPENAPI_SERVER_DEFAULT_RESOLUTION_VERSION,
} from '../src/openapi-server-default-resolution.js';

const doc = (servers: unknown, paths: unknown = { '/orders': { get: {} } }) => ({
  openapi: '3.0.3',
  servers,
  paths,
});
const regional = (region: string) => ({
  url: 'https://{region}.example.org/api/{region}',
  variables: { region: { default: region, enum: ['east', 'west'] } },
});
const east = regional('east');
const west = regional('west');
const literal = { url: 'https://east.example.org/api/east' };
const unchanged = {
  validatorVersion: '1.0.0',
  status: 'complete',
  diagnostics: [],
};
const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};
const change = (path: string, method: string, changedDefaultNames: string[]) => ({
  code: 'server-default-url-changed',
  path,
  method,
  changedDefaultNames,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI server default resolution', () => {
  it('reports a changed default once despite unchanged choices and repeated placeholders', () => {
    expect(OPENAPI_SERVER_DEFAULT_RESOLUTION_VERSION).toBe('1.0.0');
    const before = doc([east, west]);
    const after = doc([west, east]);
    const snapshot = structuredClone([before, after]);
    const result = compare(before, after);
    expect(result).toStrictEqual({
      ...unchanged,
      diagnostics: [change('/orders', 'get', ['region'])],
    });
    expect(JSON.stringify(result)).not.toMatch(/https|example|east|west/);
    expect([before, after]).toEqual(snapshot);
  });

  it('compares the entire expansion and attributes names only for identical templates', () => {
    expect(compare(doc([east]), doc([literal]))).toEqual(unchanged);
    expect(compare(doc([east]), doc([{ url: 'https://east.example.org/api/west' }]))).toEqual({
      ...unchanged,
      diagnostics: [change('/orders', 'get', [])],
    });
    const renamed = {
      url: 'https://{zone}.example.org/api/{zone}',
      variables: { zone: { default: 'east' } },
    };
    expect(compare(doc([east]), doc([renamed]))).toEqual(unchanged);
    expect(compare(doc([west]), doc([renamed])).diagnostics).toEqual([
      change('/orders', 'get', []),
    ]);
  });

  it('compares expansions before reporting changes to individual bindings', () => {
    const server = (channel: string, version: string) => ({
      url: 'https://example.org/{channel}{version}',
      variables: { channel: { default: channel }, version: { default: version } },
    });
    expect(compare(doc([server('v', '12')]), doc([server('v1', '2')]))).toEqual(unchanged);
  });

  it('uses the first server only, including when reordered', () => {
    const other = { url: 'https://other.example.org' };
    expect(compare(doc([literal, other]), doc([literal, west]))).toEqual(unchanged);
    expect(compare(doc([literal, other]), doc([other, literal])).diagnostics).toEqual([
      change('/orders', 'get', []),
    ]);
  });

  it('selects operation, path and document overrides independently on each side', () => {
    const before = doc([east], {
      '/z': { post: {}, get: { servers: [east] }, delete: {} },
      '/a': { servers: [west], post: { servers: [east] }, get: {}, put: {} },
      '/gone': { get: {} },
    });
    const after = {
      ...doc([west], {
        '/new': { get: {} },
        '/a': { put: { servers: [west] }, get: {}, post: {}, servers: [east] },
        '/z': { delete: {}, get: {}, post: { servers: [east] } },
      }),
      openapi: '3.1.1',
    };
    expect(compare(before, after)).toEqual({
      ...unchanged,
      diagnostics: [
        change('/a', 'get', ['region']),
        change('/z', 'get', ['region']),
        change('/z', 'delete', ['region']),
      ],
    });
  });

  it('orders paths and methods consistently across object insertion orders', () => {
    const one = doc([east], { '/z': { patch: {}, put: {} }, '/a': { trace: {} } });
    const two = doc([east], { '/a': { trace: {} }, '/z': { put: {}, patch: {} } });
    const after = doc([west], two.paths);
    expect(compare(one, after)).toEqual(compare(two, after));
    expect(compare(two, after).diagnostics).toEqual([
      change('/a', 'trace', ['region']),
      change('/z', 'put', ['region']),
      change('/z', 'patch', ['region']),
    ]);
  });

  it('ignores absent servers on unretained operations and skips masked defaults', () => {
    const paths = { '/a': { servers: [east], get: { servers: [west] }, put: {} } };
    const before = { openapi: '3.1.0', paths: { ...paths, '/gone': { post: {} } } };
    expect(compare(before, doc([west], paths))).toEqual(unchanged);
    expect(compare(doc([east], paths), doc([west], paths))).toEqual(unchanged);
  });

  it('sorts unique used names and ignores unused defaults, descriptions and enum order', () => {
    const server = (zone: string, api: string, extra: string) => ({
      url: 'https://{zone}.example.org:{port}/{api}/{zone}',
      variables: {
        zone: { default: zone },
        port: { default: '8443' },
        unused: { default: extra },
        api: { default: api, description: extra },
      },
    });
    const before = doc([server('east', 'v1', 'first')]);
    expect(compare(before, doc([server('east', 'v1', 'second')]))).toEqual(unchanged);
    expect(compare(before, doc([server('west', 'v2', 'second')])).diagnostics).toEqual([
      change('/orders', 'get', ['api', 'zone']),
    ]);
    const reversed = regional('east');
    reversed.variables.region.enum.reverse();
    expect(compare(doc([east]), doc([reversed]))).toEqual(unchanged);
  });

  it('suppresses earlier changes for missing or malformed selected bindings on either side', () => {
    const valid = doc([west], { '/a': { get: {} }, '/b': { put: {} } });
    const invalid = [
      { url: east.url },
      { ...east, variables: null },
      { ...east, variables: { Region: { default: 'east' } } },
      { url: 'https://{constructor}.example.org', variables: {} },
      ...[
        null,
        {},
        { default: 42 },
        { default: '' },
        { default: 'a/b' },
        { default: '{other}' },
        { default: 'east', enum: [] },
        { default: 'east', enum: 'east' },
        { default: 'east', enum: ['west'] },
        { default: 'east', enum: ['east', 1] },
        { $ref: '#/other' },
      ].map((region) => ({ ...east, variables: { region } })),
    ];
    for (const server of invalid) {
      const candidate = doc([east], {
        '/a': { get: {} },
        '/b': { put: { servers: [server, east] } },
      });
      expect(compare(valid, candidate)).toStrictEqual(inconclusive);
      expect(compare(candidate, valid)).toStrictEqual(inconclusive);
    }
  });

  it('rejects unsupported templates, ambiguous URLs and overlong expansions', () => {
    for (const url of [
      '/{region}',
      'https://{region.example.org',
      'https://{{region}}.example.org',
      'https://example.org/{}',
      'https://example.org/{+region}',
      'https://example.org/{region*}',
      'https://user@example.org',
      'https://example.org:99999',
      'https://example.org/../{region}',
      'https://example.org/%2F',
      'https://example.org?x={region}',
      'https://example.org/#anchor',
    ]) {
      expect(compare(doc([east]), doc([{ ...east, url }]))).toEqual(inconclusive);
    }
    const expanded = {
      url: 'https://example.org/{part}/{part}',
      variables: { part: { default: 'a'.repeat(256) } },
    };
    expect(compare(doc([east]), doc([expanded]))).toEqual(inconclusive);
  });

  it('never falls through a broken override or assumes an implicit server', () => {
    const base = doc([east]);
    for (const servers of [null, [], {}, [null], [{}], [{ url: 1 }]]) {
      expect(compare(base, doc([west], { '/orders': { get: { servers } } }))).toEqual(inconclusive);
      expect(compare(base, doc([west], { '/orders': { servers, get: {} } }))).toEqual(inconclusive);
    }
    for (const candidate of [
      { openapi: '3.1.0', paths: base.paths },
      { ...base, openapi: '3.2.0' },
      doc([west], { '/orders': { $ref: '#/paths/other' } }),
      doc([west], { '/orders': { get: null } }),
      doc([west], { '/orders': { GET: {} } }),
    ])
      expect(compare(base, candidate)).toEqual(inconclusive);
  });

  it('bounds both full inputs even for ignored data and unsupported documents', () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    const deep = Array.from({ length: 13 }).reduce<unknown>((child) => [child], null);
    for (const value of [
      cyclic,
      deep,
      NaN,
      undefined,
      new Date(),
      Array(1),
      'x'.repeat(513),
      Array(1001).fill(null),
      Array(20).fill(Array(1000).fill(null)),
    ]) {
      const candidate = { ...doc([east]), info: { value } };
      expect(() => compare(null, candidate)).toThrow('invalid or oversized input');
      expect(() => compare(candidate, null)).toThrow('invalid or oversized input');
    }
  });
});
