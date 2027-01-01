import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestFormatDrift } from '../src/openapi-request-format-drift.js';

const operation = (properties: Record<string, unknown>, responses: unknown = {}) => ({
  requestBody: {
    content: { 'application/json': { schema: { type: 'object', properties } } },
  },
  responses,
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestFormatDrift(before, after);

describe('offline OpenAPI request string format drift', () => {
  it('reports a newly declared date-time format as annotation drift', () => {
    expect(
      compare(
        doc({ '/events': { post: operation({ startsAt: { type: 'string' } }) } }),
        doc({
          '/events': { post: operation({ startsAt: { type: 'string', format: 'date-time' } }) },
        }),
      ),
    ).toMatchObject({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'new-request-string-format',
          path: '/events',
          method: 'post',
          property: 'startsAt',
          beforeFormat: null,
          afterFormat: 'date-time',
          interpretation: 'annotation-drift',
          enforcement: 'consumer-dependent',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports changed custom formats and removed formats with both declarations', () => {
    const before = doc({
      '/x': {
        post: operation({
          a: { type: 'string', format: 'legacy-id' },
          b: { type: 'string', format: 'email' },
        }),
      },
    });
    const after = doc({
      '/x': {
        post: operation({ a: { type: 'string', format: 'tenant-key' }, b: { type: 'string' } }),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        code: 'changed-request-string-format',
        property: 'a',
        beforeFormat: 'legacy-id',
        afterFormat: 'tenant-key',
      },
      {
        code: 'removed-request-string-format',
        property: 'b',
        beforeFormat: 'email',
        afterFormat: null,
      },
    ]);
  });

  it('ignores responses, matches literal paths and methods, and is stable across operation order', () => {
    const before = doc({
      '/a/{id}': {
        post: operation(
          { v: { type: 'string' } },
          {
            '200': {
              description: 'ok',
              content: {
                'application/json': { schema: { type: 'string', format: 'old-response' } },
              },
            },
          },
        ),
      },
      '/b': { get: operation({ v: { type: 'string' } }) },
    });
    const after = doc({
      '/b': { get: operation({ v: { type: 'string', format: 'email' } }) },
      '/a/{id}': { post: operation({ v: { type: 'string', format: 'uuid' } }) },
    });
    const result = compare(before, after);
    expect(
      result.diagnostics
        .filter((item) => item.code !== 'inconclusive')
        .map((item) => [item.path, item.method, item.afterFormat]),
    ).toEqual([
      ['/a/{id}', 'post', 'uuid'],
      ['/b', 'get', 'email'],
    ]);
    expect(compare(before, after)).toEqual(result);
  });

  it('returns inconclusive for references, compositions, malformed formats, and malformed documents', () => {
    const base = doc({ '/x': { post: operation({ v: { type: 'string', format: 'email' } }) } });
    for (const schema of [
      { $ref: '#/components/schemas/V' },
      { type: 'string', allOf: [{ format: 'uuid' }] },
      { type: 'string', format: 7 },
    ]) {
      expect(compare(base, doc({ '/x': { post: operation({ v: schema }) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    expect(compare({ openapi: '3.0.3', paths: {} }, base)).toMatchObject({
      status: 'inconclusive',
    });
  });
});
