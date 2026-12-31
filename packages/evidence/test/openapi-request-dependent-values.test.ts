import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestDependentValues } from '../src/openapi-request-dependent-values.js';

const operation = (schema: Record<string, unknown>) => ({
  requestBody: { content: { 'application/json': { schema: { type: 'object', ...schema } } } },
});
const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const guarded = (fields: string[], discriminator = 'kind', value: unknown = 'card') => ({
  if: { required: [discriminator], properties: { [discriminator]: { const: value } } },
  then: { required: fields },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestDependentValues(before, after);

describe('offline OpenAPI request dependent values', () => {
  it('reports a newly required companion for a retained discriminator value', () => {
    const before = doc({ '/pay': { post: operation(guarded(['token'])) } });
    const after = doc({ '/pay': { post: operation(guarded(['token', 'billingAddress'])) } });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-conditional-request-property',
          path: '/pay',
          method: 'post',
          discriminator: 'kind',
          value: 'card',
          property: 'billingAddress',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reordered required lists and unconditional requirements', () => {
    const make = (fields: string[], required: string[]) =>
      doc({ '/pay': { post: operation({ required, ...guarded(fields) }) } });
    expect(
      compare(make(['token', 'address'], ['always']), make(['address', 'token'], ['always'])),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(compare(make(['token'], []), make(['token', 'always'], ['always']))).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(make(['token'], ['always']), make(['token', 'always'], []))).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps methods and discriminator values independent and ignores deleted conditions', () => {
    const before = doc({
      '/pay': {
        post: operation({ ...guarded(['token']), required: [] }),
        put: operation({ ...guarded(['token'], 'kind', 'cash'), required: [] }),
      },
    });
    const after = doc({
      '/pay': {
        post: operation({ ...guarded(['token', 'billing']), required: [] }),
        put: operation({ required: [] }),
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [{ method: 'post', value: 'card', property: 'billing' }],
    });
  });

  it('does not evaluate unguarded conditions and rejects else or reference forms', () => {
    const base = doc({ '/pay': { post: operation({}) } });
    const unguarded = doc({
      '/pay': {
        post: operation({
          if: { properties: { kind: { const: 'card' } } },
          then: { required: ['token'] },
        }),
      },
    });
    expect(compare(base, unguarded)).toMatchObject({ status: 'complete', diagnostics: [] });
    for (const schema of [
      { ...guarded(['token']), else: { required: ['other'] } },
      { if: { $ref: '#/definitions/condition' }, then: { required: ['token'] } },
      {
        if: { required: ['kind'], properties: { kind: { $ref: '#/definitions/value' } } },
        then: { required: ['token'] },
      },
    ]) {
      expect(compare(base, doc({ '/pay': { post: operation(schema) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('keeps dependentRequired independent and returns deterministic versioned evidence', () => {
    const make = (fields: string[]) =>
      doc({
        '/pay': {
          post: operation({
            dependentRequired: { kind: ['legacy'] },
            ...guarded(fields),
          }),
        },
      });
    expect(compare(make(['token']), make(['token', 'address']))).toMatchObject({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [{ property: 'address', evidenceLevel: 'static_tool' }],
    });
  });
});
