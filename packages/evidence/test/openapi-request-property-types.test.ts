import { describe, expect, it } from 'vitest';
import { compareOpenApiRequestPropertyTypes } from '../src/openapi-request-property-types.js';

const primitive = (type: string, nullable?: boolean) => ({
  type,
  ...(nullable === undefined ? {} : { nullable }),
});
const objectSchema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const operation = (content: Record<string, unknown>) => ({ requestBody: { content } });
const json = (schema: unknown) => ({ 'application/json': { schema } });
const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestPropertyTypes(before, after);

describe('offline OpenAPI request property type changes', () => {
  it('distinguishes integer widening, narrowing and incompatible primitive substitutions', () => {
    const before = doc({
      '/records': {
        post: operation(
          json(
            objectSchema({
              count: primitive('integer'),
              ratio: primitive('number'),
              id: primitive('string'),
            }),
          ),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          json(
            objectSchema({
              count: primitive('number'),
              ratio: primitive('integer'),
              id: primitive('boolean'),
            }),
          ),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'widened-request-property-type',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['count'],
        oldType: 'integer',
        newType: 'number',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-request-property-type',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['id'],
        oldType: 'string',
        newType: 'boolean',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'narrowed-request-property-type',
        path: '/records',
        method: 'post',
        mediaType: 'application/json',
        propertyPath: ['ratio'],
        oldType: 'number',
        newType: 'integer',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches nested common properties and preserves names containing dots in exact paths', () => {
    const before = doc({
      '/records': {
        post: operation(
          json(objectSchema({ 'a.b': objectSchema({ nested: primitive('integer') }) })),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          json(
            objectSchema({
              'a.b': objectSchema({ nested: primitive('number'), added: primitive('string') }),
            }),
          ),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { propertyPath: ['a.b', 'nested'], oldType: 'integer', newType: 'number' },
    ]);
  });

  it('matches exact media types and retained operations while ignoring additions and unchanged operations', () => {
    const before = doc({
      '/x': {
        post: operation({
          'application/json': { schema: objectSchema({ value: primitive('string') }) },
          'text/plain': { schema: objectSchema({ value: primitive('integer') }) },
        }),
        get: operation(json(objectSchema({ value: primitive('string') }))),
      },
    });
    const after = doc({
      '/x': {
        post: operation({
          'application/json': {
            schema: objectSchema({ value: primitive('boolean'), extra: primitive('integer') }),
          },
          'text/plain': { schema: objectSchema({ value: primitive('number') }) },
          'application/xml': { schema: objectSchema({ value: primitive('integer') }) },
        }),
        get: operation(json(objectSchema({ value: primitive('string') }))),
        put: operation(json(objectSchema({ value: primitive('boolean') }))),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'post', mediaType: 'application/json', propertyPath: ['value'] },
      { method: 'post', mediaType: 'text/plain', propertyPath: ['value'] },
    ]);
  });

  it('ignores requiredness, nullability, property additions and reordered inputs', () => {
    const before = doc({
      '/z': {
        post: operation(
          json({
            ...objectSchema({ value: primitive('integer', false), optional: primitive('string') }),
            required: ['value'],
          }),
        ),
      },
      '/a': { get: operation(json(objectSchema({ stable: primitive('boolean') }))) },
    });
    const after = doc({
      '/a': { get: operation(json(objectSchema({ stable: primitive('boolean') }))) },
      '/z': {
        post: operation(
          json({
            ...objectSchema({
              optional: primitive('string'),
              added: primitive('boolean'),
              value: { type: ['null', 'integer'] },
            }),
            required: ['optional'],
          }),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
    const reorderedBefore = doc({
      '/a': { get: operation(json(objectSchema({ stable: primitive('boolean') }))) },
      '/z': {
        post: operation(
          json({
            required: ['value'],
            properties: { optional: primitive('string'), value: primitive('integer', false) },
            type: 'object',
          }),
        ),
      },
    });
    expect(compare(before, after)).toEqual(compare(reorderedBefore, after));
  });

  it('is inconclusive for conflicting or unsupported definitions on a common property', () => {
    const before = doc({
      '/x': { post: operation(json(objectSchema({ value: primitive('string') }))) },
    });
    for (const schema of [
      { $ref: '#/components/schemas/Value' },
      { type: ['string', 'integer'] },
      { type: 'string', format: 'uuid' },
      { type: 'object', properties: { child: primitive('string') }, additionalProperties: false },
    ]) {
      expect(
        compare(before, doc({ '/x': { post: operation(json(objectSchema({ value: schema }))) } })),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
    const conflicting = doc({
      '/x': {
        post: operation(
          json(objectSchema({ value: objectSchema({ nested: primitive('string') }) })),
        ),
      },
    });
    expect(compare(before, conflicting)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
