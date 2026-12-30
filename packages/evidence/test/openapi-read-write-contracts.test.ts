import { describe, expect, it } from 'vitest';
import {
  OPENAPI_READ_WRITE_CONTRACTS_VERSION,
  compareOpenApiReadWriteContracts,
} from '../src/openapi-read-write-contracts.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const objectSchema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const property = (flags: Record<string, unknown> = {}) => ({ type: 'string', ...flags });
const request = (properties: Record<string, unknown>) => ({
  requestBody: {
    content: { 'application/json': { schema: objectSchema(properties) } },
  },
});
const response = (properties: Record<string, unknown>) => ({
  description: 'OK',
  content: { 'application/json': { schema: objectSchema(properties) } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiReadWriteContracts(before, after);

describe('offline OpenAPI read/write contracts', () => {
  it('reports writable request fields becoming readOnly and readable response fields becoming writeOnly', () => {
    const before = doc({
      '/records': {
        post: {
          ...request({ locked: property(), stable: property() }),
          responses: { '200': response({ output: property(), stable: property() }) },
        },
      },
    });
    const after = doc({
      '/records': {
        post: {
          ...request({ locked: property({ readOnly: true }), stable: property() }),
          responses: {
            '200': response({ output: property({ writeOnly: true }), stable: property() }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_READ_WRITE_CONTRACTS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'request-property-became-read-only',
          path: '/records',
          method: 'post',
          property: 'locked',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'response-property-became-write-only',
          path: '/records',
          method: 'post',
          status: '200',
          property: 'output',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses OpenAPI 3.0 false defaults and ignores unchanged properties and reversed changes', () => {
    const before = doc({
      '/x': {
        put: {
          ...request({ omitted: property(), readonly: property({ readOnly: true }) }),
          responses: {
            '200': response({ omitted: property(), writeonly: property({ writeOnly: true }) }),
          },
        },
      },
    });
    const after = doc({
      '/x': {
        put: {
          ...request({ omitted: property(), readonly: property() }),
          responses: { '200': response({ omitted: property(), writeonly: property() }) },
        },
      },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(compare(after, before)).toMatchObject({
      diagnostics: [
        { code: 'request-property-became-read-only', property: 'readonly' },
        { code: 'response-property-became-write-only', property: 'writeonly' },
      ],
    });
  });

  it('matches operation identity and response status while ignoring new and removed scopes', () => {
    const before = doc({
      '/same': {
        get: {
          ...request({ name: property() }),
          responses: {
            '200': response({ name: property() }),
            '400': response({ name: property() }),
          },
        },
        post: {
          ...request({ name: property() }),
          responses: { '200': response({ name: property() }) },
        },
      },
    });
    const after = doc({
      '/same': {
        get: {
          ...request({ name: property({ readOnly: true }) }),
          responses: {
            '200': response({ name: property({ writeOnly: true }) }),
            '400': response({ name: property() }),
          },
        },
        post: {
          ...request({ name: property() }),
          responses: { '200': response({ name: property() }) },
        },
        put: {
          ...request({ name: property({ readOnly: true }) }),
          responses: { '200': response({ name: property({ writeOnly: true }) }) },
        },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'get', code: 'request-property-became-read-only', property: 'name' },
      {
        method: 'get',
        status: '200',
        code: 'response-property-became-write-only',
        property: 'name',
      },
    ]);
  });

  it('is deterministic when paths, methods, statuses, and properties are reordered', () => {
    const make = (reverse: boolean) =>
      doc(
        Object.fromEntries(
          (reverse ? ['/z', '/a'] : ['/a', '/z']).map((path) => [
            path,
            {
              post: {
                ...request(
                  Object.fromEntries(
                    (reverse ? ['b', 'a'] : ['a', 'b']).map((key) => [
                      key,
                      property({ readOnly: true }),
                    ]),
                  ),
                ),
                responses: Object.fromEntries(
                  (reverse ? ['201', '200'] : ['200', '201']).map((status) => [
                    status,
                    response({ value: property({ writeOnly: true }) }),
                  ]),
                ),
              },
            },
          ]),
        ),
      );
    expect(compare(make(false), make(true)).diagnostics).toEqual(
      compare(make(true), make(false)).diagnostics,
    );
  });

  it('returns inconclusive for contradictory flags, unresolved references, and composition', () => {
    const valid = doc({
      '/a': {
        post: { ...request({ p: property() }), responses: { '200': response({ p: property() }) } },
      },
    });
    for (const candidate of [
      doc({ '/a': { post: request({ p: property({ readOnly: true, writeOnly: true }) }) } }),
      doc({ '/a': { post: request({ p: { $ref: '#/components/schemas/P' } }) } }),
      doc({ '/a': { post: request({ p: { allOf: [] } }) } }),
      doc({
        '/a': {
          post: {
            ...request({ p: property() }),
            responses: { '200': response({ p: { oneOf: [] } }) },
          },
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('rejects malformed flags and oversized or cyclic input, without mutating documents', () => {
    const valid = doc({ '/a': { post: request({ p: property() }) } });
    expect(
      compare(valid, doc({ '/a': { post: request({ p: property({ readOnly: 'yes' }) }) } })).status,
    ).toBe('inconclusive');
    const snapshot = structuredClone(valid);
    expect(compare(valid, valid)).toMatchObject({ status: 'complete' });
    expect(valid).toEqual(snapshot);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() =>
      compare(doc({ '/a': { post: request({ ['x'.repeat(513)]: property() }) } }), valid),
    ).toThrow('invalid or oversized input');
  });
});
