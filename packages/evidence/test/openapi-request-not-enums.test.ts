import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_NOT_ENUMS_VERSION,
  compareOpenApiRequestNotEnums,
} from '../src/openapi-request-not-enums.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const strEnum = (values: string[], not?: unknown) => ({
  type: 'string',
  enum: values,
  ...(not === undefined ? {} : { not }),
});
const body = (properties: Record<string, unknown>) => ({
  content: { 'application/json': { schema: { type: 'object', properties } } },
});
const field = (schema: unknown) => ({ post: { requestBody: body({ state: schema }) } });
const compare = (before: unknown, after: unknown) => compareOpenApiRequestNotEnums(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_NOT_ENUMS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request not enum constraints', () => {
  it('reports partial exclusions from not enum and not const', () => {
    expect(
      compare(
        doc({ '/a': field(strEnum(['b', 'a', 'c'])) }),
        doc({ '/a': field(strEnum(['c', 'b', 'a'], { enum: ['b'] })) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'excluded-request-enum-values',
        path: '/a',
        method: 'post',
        mediaType: 'application/json',
        property: 'state',
        removedValues: ['b'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      compare(
        doc({ '/a': field(strEnum(['a', 'b'])) }),
        doc({ '/a': field(strEnum(['b', 'a'], { const: 'a' })) }),
      ).diagnostics[0],
    ).toMatchObject({
      code: 'excluded-request-enum-values',
      removedValues: ['a'],
    });
  });

  it('reports the empty effective domain separately', () => {
    expect(
      compare(
        doc({ '/a': field(strEnum(['a', 'b'])) }),
        doc({ '/a': field(strEnum(['a', 'b'], { enum: ['a', 'b'] })) }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'emptied-request-enum-domain',
        path: '/a',
        method: 'post',
        mediaType: 'application/json',
        property: 'state',
        beforeCount: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles disjoint exclusions, reordered declarations, and removed prohibitions', () => {
    const before = doc({ '/a': field(strEnum(['a', 'b', 'c'], { enum: ['c'] })) });
    const after = doc({ '/a': field(strEnum(['c', 'b', 'a'], { enum: ['a'] })) });
    expect(compare(before, after).diagnostics[0]).toMatchObject({
      code: 'excluded-request-enum-values',
      removedValues: ['a'],
    });
    expect(
      compare(
        doc({ '/a': field(strEnum(['a', 'b'], { const: 'a' })) }),
        doc({ '/a': field(strEnum(['a', 'b'])) }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ '/a': field(strEnum(['a', 'b'], { enum: ['a'] })) }),
        doc({ '/a': field(strEnum(['a', 'b'], { enum: ['b'] })) }),
      ).diagnostics[0],
    ).toMatchObject({ removedValues: ['b'] });
  });

  it('matches repeated property names by operation, media type, and property', () => {
    const before = doc({
      '/a': {
        post: { requestBody: body({ state: strEnum(['x', 'y']) }) },
        put: { requestBody: body({ state: strEnum(['x', 'y']) }) },
      },
    });
    const after = doc({
      '/a': {
        put: { requestBody: body({ state: strEnum(['x', 'y'], { const: 'y' }) }) },
        post: { requestBody: body({ state: strEnum(['x', 'y'], { const: 'x' }) }) },
      },
    });
    expect(compare(before, after).diagnostics.map((d) => 'path' in d && d.method)).toEqual([
      'post',
      'put',
    ]);
  });

  it('is inconclusive for malformed, referenced, composed, or unrelated restrictions', () => {
    const valid = doc({ '/a': field(strEnum(['a', 'b'])) });
    for (const schema of [
      { type: 'string', enum: ['a', 'a'] },
      { type: 'string', enum: ['a', 'b'], not: { enum: ['a'], const: 'b' } },
      { type: 'string', enum: ['a', 'b'], not: { enum: [1] } },
      { type: 'string', enum: ['a', 'b'], minLength: 1 },
      { $ref: '#/components/schemas/State' },
      { type: 'string', enum: ['a', 'b'], anyOf: [] },
    ]) {
      const candidate = doc({ '/a': field(schema) });
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });
});
