import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_DISCRIMINATOR_REQUIRED_VERSION,
  compareOpenApiResponseDiscriminatorRequired,
} from '../src/openapi-response-discriminator-required.js';

const doc = (schema: unknown) => ({
  openapi: '3.0.3',
  paths: {
    '/items': {
      get: {
        responses: {
          '200': {
            description: 'OK',
            content: { 'application/json': { schema } },
          },
        },
      },
    },
  },
});
const schema = (
  required: unknown = ['kind'],
  discriminator: unknown = { propertyName: 'kind' },
) => ({
  type: 'object',
  properties: { kind: { type: 'string' }, name: { type: 'string' } },
  required,
  discriminator,
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseDiscriminatorRequired(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_REQUIRED_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response discriminator requiredness', () => {
  it('reports optionalization even when discriminator mapping is unchanged', () => {
    const before = doc(
      schema(['kind', 'name'], { propertyName: 'kind', mapping: { cat: '#/Cat' } }),
    );
    const after = doc(schema(['name'], { propertyName: 'kind', mapping: { cat: '#/Cat' } }));
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_REQUIRED_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'optionalized-response-discriminator',
          path: '/items',
          method: 'get',
          status: '200',
          property: 'kind',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores required-list order and unrelated optional fields', () => {
    expect(
      compare(doc(schema(['kind', 'name'])), doc(schema(['name', 'kind']))).diagnostics,
    ).toEqual([]);
    expect(compare(doc(schema(['kind'])), doc(schema(['kind']))).status).toBe('complete');
  });

  it('treats an absent required list as empty and recognizes a newly required discriminator', () => {
    const absentRequired = {
      type: 'object',
      properties: { kind: { type: 'string' }, name: { type: 'string' } },
      discriminator: { propertyName: 'kind' },
    };
    expect(compare(doc(schema(['kind'])), doc(absentRequired)).diagnostics).toMatchObject([
      { code: 'optionalized-response-discriminator', property: 'kind' },
    ]);
    expect(compare(doc(schema([])), doc(schema(['kind']))).diagnostics).toEqual([]);
  });

  it('makes malformed required entries and conflicting discriminator declarations inconclusive', () => {
    expect(compare(doc(schema(['kind'])), doc(schema(['kind', 4])))).toEqual(inconclusive);
    expect(compare(doc(schema(['kind'])), doc(schema(['kind', 'kind'])))).toEqual(inconclusive);
    expect(compare(doc(schema(['kind'])), doc(schema(['kind'], { propertyName: 'name' })))).toEqual(
      inconclusive,
    );
    expect(
      compare(
        doc(schema(['kind'])),
        doc({
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['kind'],
          discriminator: { propertyName: 'kind' },
        }),
      ),
    ).toEqual(inconclusive);
  });

  it('keeps unresolved references and composed schemas inconclusive', () => {
    for (const unsupported of [
      { $ref: '#/components/schemas/Response' },
      { allOf: [{ type: 'object' }] },
    ]) {
      const candidate = doc(unsupported);
      expect(compare(doc(schema(['kind'])), candidate)).toEqual(inconclusive);
    }
  });
});
