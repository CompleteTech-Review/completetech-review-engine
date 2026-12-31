import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION,
  compareOpenApiRequestMediaDefaultFit,
} from '../src/openapi-request-media-default-fit.js';

const media = (defaultValue: unknown, required: unknown = []) => ({
  schema: { type: 'object', default: defaultValue, required },
});
const doc = (content: Record<string, unknown>, path = '/items', method = 'post') => ({
  openapi: '3.1.0',
  paths: { [path]: { [method]: { requestBody: { content } } } },
});
const compare = compareOpenApiRequestMediaDefaultFit;
const diag = (
  cause: 'required-keys-added' | 'default-dropped-keys',
  missingKeys: string[],
  mediaType = 'application/json',
) => ({
  code: 'request-media-default-missing-required-keys',
  cause,
  path: '/items',
  method: 'post',
  mediaType,
  missingKeys,
  evidenceLevel: 'static_tool',
});

describe('OpenAPI request media default fit', () => {
  it('reports a retained default invalidated by newly required top-level keys', () => {
    expect(
      compare(
        doc({ 'application/json': media({ id: null }, []) }),
        doc({ 'application/json': media({ id: null }, ['id', 'name']) }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION,
      status: 'complete',
      diagnostics: [diag('required-keys-added', ['name'])],
    });
  });

  it('distinguishes a changed default that drops keys and treats null as present', () => {
    expect(
      compare(
        doc({ 'application/json': media({ keep: null, drop: true }, ['keep']) }),
        doc({ 'application/json': media({ keep: null }, ['keep', 'drop']) }),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [diag('default-dropped-keys', ['drop'])],
    });
  });

  it('matches by exact path, method, and media type and handles repeated media types independently', () => {
    const before = {
      openapi: '3.0.3',
      paths: {
        '/items': {
          post: {
            requestBody: {
              content: { 'application/json': media({ a: 1 }), 'application/xml': media({ x: 1 }) },
            },
          },
          put: { requestBody: { content: { 'application/json': media({ p: 1 }) } } },
        },
      },
    };
    const after = {
      openapi: '3.0.3',
      paths: {
        '/items': {
          post: {
            requestBody: {
              content: {
                'application/json': media({ a: 1 }, ['b']),
                'application/xml': media({ x: 1 }, ['y']),
              },
            },
          },
          put: { requestBody: { content: { 'application/json': media({ p: 1 }, ['q']) } } },
        },
      },
    };
    const result = compare(before, after);
    expect(result.diagnostics).toEqual([
      { ...diag('required-keys-added', ['q']), path: '/items', method: 'put' },
      diag('required-keys-added', ['b']),
      { ...diag('required-keys-added', ['y'], 'application/xml'), path: '/items', method: 'post' },
    ]);
  });

  it('accepts empty defaults, checks only top-level names, and ignores unavailable schemas', () => {
    expect(
      compare(
        doc({ 'application/json': media({}, ['required']) }),
        doc({ 'application/json': media({}, ['required']) }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ 'application/json': media({ nested: { child: 1 } }, ['child']) }),
        doc({ 'application/json': media({ nested: { child: 1 } }, ['child']) }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ 'application/json': {} }),
        doc({ 'application/json': { schema: { $ref: '#/components/schemas/X' } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report already missing keys, removed media, changed operations, or newly added operations', () => {
    expect(
      compare(
        doc({ 'application/json': media({}, ['old']) }),
        doc({ 'application/json': media({}, ['old', 'new']) }),
      ).diagnostics,
    ).toEqual([diag('required-keys-added', ['new'])]);
    expect(
      compare(doc({ 'application/json': media({}) }), doc({ 'text/plain': media({}, ['x']) }))
        .diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ 'application/json': media({}) }, '/items', 'post'),
        doc({ 'application/json': media({}, ['x']) }, '/items', 'put'),
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for malformed relevant structures and rejects unsafe graphs', () => {
    for (const candidate of [
      doc({ 'application/json': media({}, ['x', 1]) }),
      doc({ 'application/json': { schema: { type: 'object', default: [], required: [] } } }),
      doc({
        'application/json': { schema: { type: 'object', default: {}, required: [], extra: true } },
      }),
      { openapi: '3.1.0', paths: { '/items': { post: { requestBody: { content: [] } } } } },
    ])
      expect(compare(doc({}), candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });

  it('sorts output deterministically, does not mutate inputs, and enforces exact boundaries', () => {
    const before = doc({ 'application/json': media({ z: null, a: 1 }) });
    const after = doc({ 'application/json': media({}, ['z', 'a']) });
    const snapshot = structuredClone(after);
    expect(compare(before, after)).toEqual(
      compare(
        doc({ 'application/json': media({ a: 1, z: null }) }),
        doc({ 'application/json': media({}, ['a', 'z']) }),
      ),
    );
    expect(compare(before, after).diagnostics).toEqual([diag('default-dropped-keys', ['a', 'z'])]);
    expect(after).toEqual(snapshot);
    const maximum = doc({
      'application/json': media(
        {},
        Array.from({ length: 100 }, (_, i) => `k${i}`),
      ),
    });
    expect(compare(maximum, maximum).status).toBe('complete');
    const excessive = doc({
      'application/json': media(
        {},
        Array.from({ length: 101 }, (_, i) => `k${i}`),
      ),
    });
    expect(compare(excessive, doc({})).status).toBe('inconclusive');
    const longKey = 'k'.repeat(513);
    expect(() => compare(doc({}), doc({ 'application/json': media({}, [longKey]) }))).toThrow(
      'invalid or oversized input',
    );
  });
});
