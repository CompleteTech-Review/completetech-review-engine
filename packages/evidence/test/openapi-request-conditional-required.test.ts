import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION,
  compareOpenApiRequestConditionalRequired,
} from '../src/openapi-request-conditional-required.js';

const schema = (options: Record<string, unknown> = {}) => ({ type: 'object', ...options });
const predicate = (constant: unknown, property = 'kind') => ({
  properties: { [property]: { const: constant } },
  required: [property],
});
const operation = (requestSchema: unknown) => ({
  requestBody: { content: { 'application/json': { schema: requestSchema } } },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestConditionalRequired(before, after);

describe('offline OpenAPI conditional request requirements', () => {
  it('reports additions in each matching branch and excludes unconditional requirements', () => {
    const before = doc({
      '/records': {
        post: operation(
          schema({
            required: ['always'],
            if: predicate('card'),
            then: { required: ['always', 'old'] },
            else: { required: ['always'] },
          }),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          schema({
            required: ['always'],
            if: predicate('card'),
            then: { required: ['newThen', 'old', 'always'] },
            else: { required: ['newElse', 'always'] },
          }),
        ),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_CONDITIONAL_REQUIRED_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'new-conditional-required-request-property',
          path: '/records',
          method: 'post',
          branch: 'then',
          discriminator: 'kind',
          constant: 'card',
          property: 'newThen',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-conditional-required-request-property',
          path: '/records',
          method: 'post',
          branch: 'else',
          discriminator: 'kind',
          constant: 'card',
          property: 'newElse',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches predicates exactly and treats requirement arrays as sets', () => {
    const old = schema({ if: predicate('kind-a'), then: { required: ['a', 'b'] } });
    const reordered = schema({ if: predicate('kind-a'), then: { required: ['b', 'a'] } });
    expect(
      compare(
        doc({ '/a': { post: operation(old) } }),
        doc({ '/a': { post: operation(reordered) } }),
      ).diagnostics,
    ).toEqual([]);

    const changedConstant = schema({
      if: predicate('kind-b'),
      then: { required: ['a', 'b', 'c'] },
    });
    expect(
      compare(
        doc({ '/a': { post: operation(old) } }),
        doc({ '/a': { post: operation(changedConstant) } }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });

    const numeric = schema({ if: predicate(1), then: { required: ['a'] } });
    const string = schema({ if: predicate('1'), then: { required: ['a', 'b'] } });
    expect(
      compare(
        doc({ '/a': { post: operation(numeric) } }),
        doc({ '/a': { post: operation(string) } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports a requirement moved into the other branch and ignores unchanged unconditional requirements', () => {
    const before = schema({
      required: ['always'],
      if: predicate(false),
      then: { required: ['always', 'moved'] },
      else: { required: ['always'] },
    });
    const after = schema({
      required: ['always'],
      if: predicate(false),
      then: { required: ['always'] },
      else: { required: ['moved', 'always'] },
    });
    expect(
      compare(doc({ '/a': { post: operation(before) } }), doc({ '/a': { post: operation(after) } }))
        .diagnostics,
    ).toMatchObject([{ branch: 'else', property: 'moved' }]);
  });

  it('is inconclusive for unsupported predicates, unresolved references and ambiguous composition', () => {
    const base = schema({ if: predicate('x'), then: { required: [] } });
    const invalid = [
      schema({
        if: { properties: { kind: { enum: ['x'] } }, required: ['kind'] },
        then: { required: ['a'] },
      }),
      schema({
        if: { properties: { kind: { const: ['x'] } }, required: ['kind'] },
        then: { required: ['a'] },
      }),
      schema({ if: predicate('x'), then: { required: ['a'], $ref: '#/components/schemas/X' } }),
      schema({ if: predicate('x'), then: { required: ['a'] }, allOf: [] }),
      { $ref: '#/components/schemas/Body' },
    ];
    for (const candidate of invalid) {
      expect(
        compare(
          doc({ '/a': { post: operation(base) } }),
          doc({ '/a': { post: operation(candidate) } }),
        ),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('does not expose schema payloads, is deterministic and bounds input', () => {
    const before = doc({
      '/a': { post: operation(schema({ if: predicate('x'), then: { required: [] } })) },
    });
    const after = doc({
      '/a': {
        post: operation(schema({ if: predicate('x'), then: { required: ['secretField'] } })),
      },
    });
    const output = compare(before, after);
    expect(JSON.stringify(output)).not.toContain('application/json');
    expect(JSON.stringify(output)).not.toContain('schema');
    expect(output).toEqual(compare(before, after));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
});
