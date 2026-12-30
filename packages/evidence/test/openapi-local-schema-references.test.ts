import { describe, expect, it } from 'vitest';
import { compareOpenApiLocalSchemaRequestProperties } from '../src/openapi-local-schema-references.js';

const schema = (required: unknown[] = [], properties: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  required,
});
const operation = (requestSchema: unknown) => ({
  requestBody: { content: { 'application/json': { schema: requestSchema } } },
});
const doc = (paths: unknown, schemas?: Record<string, unknown>) => ({
  openapi: '3.0.3',
  paths,
  ...(schemas !== undefined ? { components: { schemas } } : {}),
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiLocalSchemaRequestProperties(before, after);

describe('offline OpenAPI local schema reference adapter', () => {
  it('detects a newly required field when an unchanged reference target changes', () => {
    const before = doc(
      { '/orders': { post: operation({ $ref: '#/components/schemas/CreateOrder' }) } },
      { CreateOrder: schema(['id'], { id: {}, amount: {} }) },
    );
    const after = doc(
      { '/orders': { post: operation({ $ref: '#/components/schemas/CreateOrder' }) } },
      { CreateOrder: schema(['id', 'amount'], { id: {}, amount: {} }) },
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-request-property',
          path: '/orders',
          method: 'post',
          property: 'amount',
          evidenceLevel: 'static_tool',
          beforeRef: '#/components/schemas/CreateOrder',
          afterRef: '#/components/schemas/CreateOrder',
        },
      ],
    });
  });

  it('decodes RFC 6901 escaped component names without double-unescaping', () => {
    const before = doc(
      { '/items': { post: operation({ $ref: '#/components/schemas/order~1item~0v1~01' }) } },
      { 'order/item~v1~1': schema(['id'], { id: {}, code: {} }) },
    );
    const after = doc(
      { '/items': { post: operation({ $ref: '#/components/schemas/order~1item~0v1~01' }) } },
      { 'order/item~v1~1': schema(['id', 'code'], { id: {}, code: {} }) },
    );

    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-request-property',
          path: '/items',
          method: 'post',
          property: 'code',
          evidenceLevel: 'static_tool',
          beforeRef: '#/components/schemas/order~1item~0v1~01',
          afterRef: '#/components/schemas/order~1item~0v1~01',
        },
      ],
    });
  });

  it('treats equivalent inline and referenced shapes as equal and attaches available pointers', () => {
    const inlineDoc = doc({
      '/users': { post: operation(schema(['email'], { email: {}, name: {} })) },
    });
    const refDoc = doc(
      { '/users': { post: operation({ $ref: '#/components/schemas/User' }) } },
      { User: schema(['email'], { email: {}, name: {} }) },
    );

    expect(compare(inlineDoc, refDoc)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(refDoc, inlineDoc)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });

    const refAfterMoreRequired = doc(
      { '/users': { post: operation({ $ref: '#/components/schemas/User' }) } },
      { User: schema(['email', 'name'], { email: {}, name: {} }) },
    );
    expect(compare(inlineDoc, refAfterMoreRequired).diagnostics).toEqual([
      {
        code: 'new-required-request-property',
        path: '/users',
        method: 'post',
        property: 'name',
        evidenceLevel: 'static_tool',
        afterRef: '#/components/schemas/User',
      },
    ]);

    const inlineAfterMoreRequired = doc({
      '/users': { post: operation(schema(['email', 'name'], { email: {}, name: {} })) },
    });
    expect(compare(refDoc, inlineAfterMoreRequired).diagnostics).toEqual([
      {
        code: 'new-required-request-property',
        path: '/users',
        method: 'post',
        property: 'name',
        evidenceLevel: 'static_tool',
        beforeRef: '#/components/schemas/User',
      },
    ]);
  });

  it('follows chained local references and preserves the original pointer', () => {
    const before = doc(
      { '/jobs': { post: operation({ $ref: '#/components/schemas/JobAlias' }) } },
      {
        JobAlias: { $ref: '#/components/schemas/JobV1' },
        JobV1: { $ref: '#/components/schemas/JobBase' },
        JobBase: schema(['id'], { id: {}, owner: {} }),
      },
    );
    const after = doc(
      { '/jobs': { post: operation({ $ref: '#/components/schemas/JobAlias' }) } },
      {
        JobAlias: { $ref: '#/components/schemas/JobBase' },
        JobBase: schema(['id', 'owner'], { id: {}, owner: {} }),
      },
    );

    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-required-request-property',
        path: '/jobs',
        method: 'post',
        property: 'owner',
        evidenceLevel: 'static_tool',
        beforeRef: '#/components/schemas/JobAlias',
        afterRef: '#/components/schemas/JobAlias',
      },
    ]);
  });

  it('resolves each revision against its own components and supports a corrected change', () => {
    const before = doc(
      { '/records': { post: operation({ $ref: '#/components/schemas/Record' }) } },
      { Record: schema(['id'], { id: {}, token: {} }) },
    );
    const breaking = doc(
      { '/records': { post: operation({ $ref: '#/components/schemas/Record' }) } },
      { Record: schema(['id', 'token'], { id: {}, token: {} }) },
    );
    const corrected = doc(
      { '/records': { post: operation({ $ref: '#/components/schemas/Record' }) } },
      { Record: schema(['id'], { id: {}, token: {} }) },
    );

    expect(compare(before, breaking).diagnostics).toHaveLength(1);
    expect(compare(before, corrected)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive on cycles, missing targets, unsupported siblings and external refs', () => {
    const valid = doc({ '/a': { post: operation(schema(['id'])) } });
    const cases: unknown[] = [
      // Self cycle
      doc(
        { '/a': { post: operation({ $ref: '#/components/schemas/Loop' }) } },
        { Loop: { $ref: '#/components/schemas/Loop' } },
      ),
      // Multi-step cycle
      doc(
        { '/a': { post: operation({ $ref: '#/components/schemas/A' }) } },
        {
          A: { $ref: '#/components/schemas/B' },
          B: { $ref: '#/components/schemas/A' },
        },
      ),
      // Missing target
      doc({ '/a': { post: operation({ $ref: '#/components/schemas/Missing' }) } }, {}),
      // Unsupported sibling on operation ref
      doc(
        {
          '/a': {
            post: operation({
              $ref: '#/components/schemas/Body',
              description: 'not allowed here',
            }),
          },
        },
        { Body: schema(['id']) },
      ),
      // Unsupported sibling on chained target
      doc(
        { '/a': { post: operation({ $ref: '#/components/schemas/Alias' }) } },
        {
          Alias: { $ref: '#/components/schemas/Body', nullable: true },
          Body: schema(['id']),
        },
      ),
      // External document ref
      doc({ '/a': { post: operation({ $ref: 'https://example.com/schemas.json#/Body' }) } }, {}),
      // Relative file ref
      doc({ '/a': { post: operation({ $ref: './common.yaml#/components/schemas/Body' }) } }, {}),
      // Non-component local pointer
      doc({ '/a': { post: operation({ $ref: '#/paths/~1a/post' }) } }, {}),
      // Invalid escape sequence
      doc(
        { '/a': { post: operation({ $ref: '#/components/schemas/Bad~2Name' }) } },
        { 'Bad~2Name': schema(['id']) },
      ),
      // Sub-property pointer
      doc(
        { '/a': { post: operation({ $ref: '#/components/schemas/Body/properties/id' }) } },
        { Body: schema(['id'], { id: schema([]) }) },
      ),
      // Prototype key lookup is ignored
      doc({ '/a': { post: operation({ $ref: '#/components/schemas/toString' }) } }, {}),
    ];

    for (const candidate of cases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds input, rejects JS object cycles, and never mutates original inputs', () => {
    const before = doc(
      { '/a': { post: operation({ $ref: '#/components/schemas/Body' }) } },
      { Body: schema(['id'], { id: {}, name: {} }) },
    );
    const after = doc(
      { '/a': { post: operation({ $ref: '#/components/schemas/Body' }) } },
      { Body: schema(['id', 'name'], { id: {}, name: {} }) },
    );
    const beforeSnap = structuredClone(before);
    const afterSnap = structuredClone(after);

    const first = compare(before, after);
    const second = compare(before, after);
    expect(first).toEqual(second);
    expect(before).toEqual(beforeSnap);
    expect(after).toEqual(afterSnap);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });

  it('returns inconclusive when reference chain exceeds the depth limit', () => {
    const schemas: Record<string, unknown> = {};
    for (let i = 0; i < 13; i++) {
      schemas[`S${i}`] = { $ref: `#/components/schemas/S${i + 1}` };
    }
    schemas.S13 = schema(['id']);

    const before = doc({ '/a': { post: operation(schema(['id'])) } });
    const after = doc({ '/a': { post: operation({ $ref: '#/components/schemas/S0' }) } }, schemas);

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('returns inconclusive for unsupported top-level or components sections', () => {
    const valid = doc({ '/a': { post: operation(schema(['id'])) } });
    const withParameters = {
      openapi: '3.0.3',
      paths: { '/a': { post: operation(schema(['id'])) } },
      components: { schemas: {}, parameters: {} },
    };
    expect(compare(valid, withParameters)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
