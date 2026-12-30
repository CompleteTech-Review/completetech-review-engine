import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_ALTERNATIVES_VERSION,
  compareOpenApiResponseAlternatives,
} from '../src/openapi-response-alternatives.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const branch = (tag: string, description = 'variant') => ({
  type: 'object',
  required: ['kind'],
  properties: { kind: { type: 'string', enum: [tag] }, value: { type: 'string' } },
  description,
});
const response = (tags: string[], description = 'response', discriminator?: string) => ({
  description,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        oneOf: tags.map((tag) => branch(tag)),
        ...(discriminator ? { discriminator: { propertyName: discriminator } } : {}),
      },
    },
  },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseAlternatives(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_ALTERNATIVES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI tagged response alternatives', () => {
  it('reports added tags by retained operation and response location with static_tool attribution', () => {
    expect(
      compare(
        doc({ '/orders': { get: { responses: { '200': response(['open', 'closed']) } } } }),
        doc({
          '/orders': { get: { responses: { '200': response(['open', 'pending', 'closed']) } } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_RESPONSE_ALTERNATIVES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'added-response-alternative',
          path: '/orders',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          tag: 'kind',
          addedTags: ['pending'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches reordered branches and ignores edited descriptions when tag sets are unchanged', () => {
    const old = response(['open', 'closed']);
    const updated = response(['closed', 'open'], 'new response text');
    expect(
      compare(
        doc({ '/x': { get: { responses: { '200': old } } } }),
        doc({ '/x': { get: { responses: { '200': updated } } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores removal only and reports additions when sets both lose and gain tags', () => {
    expect(
      compare(
        doc({ '/x': { get: { responses: { '200': response(['a', 'b']) } } } }),
        doc({ '/x': { get: { responses: { '200': response(['b']) } } } }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ '/x': { get: { responses: { '200': response(['a', 'b']) } } } }),
        doc({ '/x': { get: { responses: { '200': response(['b', 'c']) } } } }),
      ).diagnostics[0],
    ).toMatchObject({ addedTags: ['c'] });
  });

  it('treats optional tags, duplicates, refs and inconsistent discriminator selection as inconclusive', () => {
    const make = (branches: unknown[], discriminator?: unknown) => ({
      type: 'object',
      oneOf: branches,
      ...(discriminator ? { discriminator } : {}),
    });
    const optional = {
      type: 'object',
      required: [],
      properties: { kind: { type: 'string', enum: ['a'] } },
    };
    const duplicate = branch('a');
    const valid = branch('b');
    const run = (schema: unknown) =>
      compare(
        doc({
          '/x': {
            get: {
              responses: { '200': { content: { 'application/json': { schema } } } },
            },
          },
        }),
        doc({ '/x': { get: { responses: { '200': response(['a', 'b']) } } } }),
      );
    expect(run(make([optional, valid]))).toEqual(inconclusive);
    expect(run(make([duplicate, branch('a')]))).toEqual(inconclusive);
    expect(run(make([{ $ref: '#/components/schemas/A' }, valid]))).toEqual(inconclusive);
    expect(run(make([branch('a'), valid], { propertyName: 'other' }))).toEqual(inconclusive);
  });

  it('throws a fixed error for malformed arrays and oversized inputs', () => {
    const holey = new Array(2);
    const malformed = doc({
      '/x': {
        get: {
          responses: {
            '200': {
              content: { 'application/json': { schema: { type: 'object', oneOf: holey } } },
            },
          },
        },
      },
    });
    expect(() => compare(malformed, malformed)).toThrow('invalid or oversized input');
    const oversized = { openapi: '3.0.3', paths: {}, extra: 'x'.repeat(513) };
    expect(() => compare(oversized, oversized)).toThrow('invalid or oversized input');
  });
});
