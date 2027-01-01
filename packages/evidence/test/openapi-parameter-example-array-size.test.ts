import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
  compareOpenApiParameterExampleArraySize,
} from '../src/openapi-parameter-example-array-size.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const arrayQueryParam = (
  name: string,
  options: {
    minItems?: number;
    maxItems?: number;
    examples?: Record<string, unknown>;
    items?: Record<string, unknown>;
    style?: string;
    explode?: boolean;
    required?: boolean;
  } = {},
) => {
  const schema: Record<string, unknown> = {
    type: 'array',
    ...(options.items !== undefined ? { items: options.items } : { items: { type: 'string' } }),
    ...(options.minItems !== undefined ? { minItems: options.minItems } : {}),
    ...(options.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
  };
  return {
    name,
    in: 'query',
    ...(options.required !== undefined ? { required: options.required } : {}),
    ...(options.style !== undefined ? { style: options.style } : {}),
    ...(options.explode !== undefined ? { explode: options.explode } : {}),
    schema,
    ...(options.examples !== undefined ? { examples: options.examples } : {}),
  };
};

const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterExampleArraySize(before, after);

describe('offline OpenAPI parameter example array size comparison', () => {
  it('accepts examples that sit on exact minItems and maxItems boundaries', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 0,
              maxItems: 5,
              examples: {
                empty: { value: [] },
                two: { value: ['a', 'b'] },
                three: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 2,
              maxItems: 3,
              examples: {
                empty: { value: [] },
                two: { value: ['a', 'b'] },
                three: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          exampleName: 'empty',
          reason: 'below-min-items',
          actualLength: 0,
          before: { minItems: 0, maxItems: 5 },
          after: { minItems: 2, maxItems: 3 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports an unchanged empty array when minItems is raised from default 0 to 1', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('ids', {
              examples: { none: { value: [] } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('ids', {
              minItems: 1,
              examples: { none: { value: [] } },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'ids', in: 'query' },
          exampleName: 'none',
          reason: 'below-min-items',
          actualLength: 0,
          before: { minItems: 0, maxItems: null },
          after: { minItems: 1, maxItems: null },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports an unchanged example that exceeds a newly introduced or tightened maxItems', () => {
    const before = doc({
      '/search': {
        get: {
          parameters: [
            arrayQueryParam('fields', {
              examples: {
                many: { value: ['a', 'b', 'c', 'd'] },
                fit: { value: ['a', 'b'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/search': {
        get: {
          parameters: [
            arrayQueryParam('fields', {
              maxItems: 3,
              examples: {
                many: { value: ['a', 'b', 'c', 'd'] },
                fit: { value: ['a', 'b'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/search',
          method: 'get',
          parameter: { name: 'fields', in: 'query' },
          exampleName: 'many',
          reason: 'above-max-items',
          actualLength: 4,
          before: { minItems: 0, maxItems: null },
          after: { minItems: 0, maxItems: 3 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves inherited path-level declarations and operation-level overrides', () => {
    const before = doc({
      '/items': {
        parameters: [
          arrayQueryParam('tags', {
            maxItems: 5,
            examples: {
              four: { value: ['a', 'b', 'c', 'd'] },
            },
          }),
        ],
        get: {},
        post: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              examples: {
                four: { value: ['a', 'b', 'c', 'd'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        parameters: [
          arrayQueryParam('tags', {
            maxItems: 2,
            examples: {
              four: { value: ['a', 'b', 'c', 'd'] },
            },
          }),
        ],
        get: {},
        post: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 4,
              examples: {
                four: { value: ['a', 'b', 'c', 'd'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          exampleName: 'four',
          reason: 'above-max-items',
          actualLength: 4,
          before: { minItems: 0, maxItems: 5 },
          after: { minItems: 0, maxItems: 2 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes two paths using the same parameter name and orders deterministically', () => {
    const before = doc({
      '/zeta': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              examples: {
                sample: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
      '/alpha': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              examples: {
                sample: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/zeta': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 2,
              examples: {
                sample: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
      '/alpha': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 3,
              examples: {
                sample: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/zeta',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          exampleName: 'sample',
          reason: 'above-max-items',
          actualLength: 3,
          before: { minItems: 0, maxItems: 5 },
          after: { minItems: 0, maxItems: 2 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('handles simultaneous minItems and maxItems changes on multiple examples', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 1,
              maxItems: 5,
              examples: {
                tooSmall: { value: ['a'] },
                ok: { value: ['a', 'b', 'c'] },
                tooLarge: { value: ['a', 'b', 'c', 'd', 'e'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 2,
              maxItems: 4,
              examples: {
                tooSmall: { value: ['a'] },
                ok: { value: ['a', 'b', 'c'] },
                tooLarge: { value: ['a', 'b', 'c', 'd', 'e'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          exampleName: 'tooLarge',
          reason: 'above-max-items',
          actualLength: 5,
          before: { minItems: 1, maxItems: 5 },
          after: { minItems: 2, maxItems: 4 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'parameter-example-out-of-bounds',
          path: '/items',
          method: 'get',
          parameter: { name: 'tags', in: 'query' },
          exampleName: 'tooSmall',
          reason: 'below-min-items',
          actualLength: 1,
          before: { minItems: 1, maxItems: 5 },
          after: { minItems: 2, maxItems: 4 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not report pre-existing invalid examples', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 2,
              maxItems: 3,
              examples: {
                alreadyShort: { value: ['a'] },
                alreadyLong: { value: ['a', 'b', 'c', 'd'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 3,
              maxItems: 3,
              examples: {
                alreadyShort: { value: ['a'] },
                alreadyLong: { value: ['a', 'b', 'c', 'd'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('does not report a corrected or modified example', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              examples: {
                sample: { value: ['a', 'b', 'c', 'd'] },
                updated: { value: ['a', 'b', 'c'] },
              },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 2,
              examples: {
                sample: { value: ['a', 'b'] },
                updated: { value: ['x', 'y', 'z'] },
              },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps parameter-level examples separate from requestBody and item schema examples', () => {
    const before = doc({
      '/items': {
        post: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              items: {
                type: 'string',
                example: 'item-example',
                examples: ['one', 'two', 'three', 'four'],
              },
              examples: {
                valid: { value: ['a'] },
              },
            }),
          ],
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'array', maxItems: 5, items: { type: 'string' } },
                examples: {
                  bodyExample: { value: ['a', 'b', 'c', 'd'] },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 2,
              items: {
                type: 'string',
                example: 'item-example',
                examples: ['one', 'two', 'three', 'four'],
              },
              examples: {
                valid: { value: ['a'] },
              },
            }),
          ],
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'array', maxItems: 2, items: { type: 'string' } },
                examples: {
                  bodyExample: { value: ['a', 'b', 'c', 'd'] },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('matches operations by (path, method), not operationId, and ignores non-array or non-query parameters', () => {
    const before = doc({
      '/items': {
        get: {
          operationId: 'listItems',
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              examples: { sample: { value: ['a', 'b', 'c'] } },
            }),
            { name: 'page', in: 'query', schema: { type: 'integer' } },
            {
              name: 'X-Tags',
              in: 'header',
              schema: { type: 'array', items: { type: 'string' }, maxItems: 5 },
              examples: { sample: { value: ['a', 'b', 'c'] } },
            },
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        post: {
          operationId: 'listItems',
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 1,
              examples: { sample: { value: ['a', 'b', 'c'] } },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('declines duplicate parameters in the same list as inconclusive', () => {
    const makeDoc = (maxItems: number) =>
      doc({
        '/items': {
          get: {
            parameters: [
              arrayQueryParam('tags', {
                maxItems,
                examples: { sample: { value: ['a', 'b'] } },
              }),
              arrayQueryParam('tags', {
                maxItems,
                examples: { sample: { value: ['a', 'b'] } },
              }),
            ],
          },
        },
      });
    expect(compare(makeDoc(5), makeDoc(1))).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('declines content-based alternatives as inconclusive', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            {
              name: 'filter',
              in: 'query',
              content: {
                'application/json': {
                  schema: { type: 'array', items: { type: 'string' }, maxItems: 5 },
                },
              },
            },
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            {
              name: 'filter',
              in: 'query',
              content: {
                'application/json': {
                  schema: { type: 'array', items: { type: 'string' }, maxItems: 1 },
                },
              },
            },
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('declines parameter, schema, item, and example references as inconclusive', () => {
    const paramRef = doc({
      '/items': {
        get: { parameters: [{ $ref: '#/components/parameters/Tags' }] },
      },
    });
    expect(compare(paramRef, paramRef)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const schemaRef = doc({
      '/items': {
        get: {
          parameters: [
            {
              name: 'tags',
              in: 'query',
              schema: { $ref: '#/components/schemas/Tags' },
            },
          ],
        },
      },
    });
    expect(compare(schemaRef, schemaRef)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const itemRef = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              items: { $ref: '#/components/schemas/Tag' },
              examples: { sample: { value: ['a'] } },
            }),
          ],
        },
      },
    });
    expect(compare(itemRef, itemRef)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const exampleRef = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              examples: { sample: { $ref: '#/components/examples/Tags' } },
            }),
          ],
        },
      },
    });
    expect(compare(exampleRef, exampleRef)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const externalExample = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              examples: { sample: { externalValue: 'https://example.invalid/tags.json' } },
            }),
          ],
        },
      },
    });
    expect(compare(externalExample, externalExample)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('declines contradictory minItems and maxItems limits as inconclusive', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 0,
              maxItems: 5,
              examples: { sample: { value: ['a', 'b'] } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              minItems: 4,
              maxItems: 2,
              examples: { sample: { value: ['a', 'b'] } },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('does not infer serialized wire values from non-array example strings', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              style: 'form',
              explode: false,
              maxItems: 5,
              examples: { csv: { value: 'a,b,c,d' } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              style: 'form',
              explode: false,
              maxItems: 2,
              examples: { csv: { value: 'a,b,c,d' } },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('rejects cyclic and oversized inputs with a fixed error', () => {
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() => compare(doc({ [`/${longString}`]: {} }), doc({}))).toThrow(
      'invalid or oversized input',
    );
  });

  it('emits inconclusive when any retained example fails in an otherwise valid document', () => {
    const before = doc({
      '/alpha': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 5,
              examples: { sample: { value: ['a', 'b', 'c'] } },
            }),
          ],
        },
      },
      '/beta': {
        get: {
          parameters: [
            arrayQueryParam('ids', {
              minItems: 3,
              maxItems: 1,
              examples: { sample: { value: ['x'] } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/alpha': {
        get: {
          parameters: [
            arrayQueryParam('tags', {
              maxItems: 1,
              examples: { sample: { value: ['a', 'b', 'c'] } },
            }),
          ],
        },
      },
      '/beta': {
        get: {
          parameters: [
            arrayQueryParam('ids', {
              minItems: 3,
              maxItems: 1,
              examples: { sample: { value: ['x'] } },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ARRAY_SIZE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
