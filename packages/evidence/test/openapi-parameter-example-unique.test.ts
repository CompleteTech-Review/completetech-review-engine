import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_EXAMPLE_UNIQUE_VERSION,
  compareOpenApiParameterExampleUnique,
} from '../src/openapi-parameter-example-unique.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const param = (
  name: string,
  options: {
    in?: string;
    values?: unknown[];
    unique?: boolean;
    type?: string;
    exampleName?: string;
  } = {},
) => ({
  name,
  in: options.in ?? 'query',
  schema: {
    type: 'array',
    items: options.type ? { type: options.type } : {},
    ...(options.values ? { example: options.values } : {}),
    ...(options.unique === undefined ? {} : { uniqueItems: options.unique }),
  },
  ...(options.exampleName
    ? { examples: { [options.exampleName]: { value: options.values } } }
    : {}),
});
const compare = compareOpenApiParameterExampleUnique;

describe('OpenAPI retained parameter example uniqueItems', () => {
  it('reports duplicate positions for retained examples after uniqueness is enabled', () => {
    expect(
      compare(
        doc({ '/x': { get: { parameters: [param('ids', { values: [1, 0, -0, 1] })] } } }),
        doc({
          '/x': { get: { parameters: [param('ids', { values: [1, 0, -0, 1], unique: true })] } },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_UNIQUE_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-duplicates-with-unique-items',
          path: '/x',
          method: 'get',
          parameter: { name: 'ids', in: 'query' },
          example: 'schema:example',
          duplicateIndices: [
            [0, 3],
            [1, 2],
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves inherited parameters, operation overrides, and case-insensitive header identities', () => {
    const before = doc({
      '/x': {
        parameters: [
          param('q', { values: ['a', 'a'] }),
          param('X-Tag', { in: 'header', values: ['h', 'h'], type: 'string' }),
        ],
        get: {
          parameters: [
            param('q', { values: ['z', 'z'] }),
            param('x-tag', { in: 'header', values: ['h', 'h'], type: 'string' }),
          ],
        },
        post: {},
      },
    });
    const after = doc({
      '/x': {
        parameters: [
          param('q', { values: ['a', 'a'], unique: true }),
          param('x-tag', { in: 'header', values: ['h', 'h'], type: 'string', unique: true }),
        ],
        get: {
          parameters: [
            param('q', { values: ['z', 'z'] }),
            param('X-TAG', { in: 'header', values: ['h', 'h'], type: 'string', unique: true }),
          ],
        },
        post: {},
      },
    });
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/x',
          method: 'post',
          parameter: { name: 'q', in: 'query' },
        }),
        expect.objectContaining({
          path: '/x',
          method: 'post',
          parameter: { name: 'x-tag', in: 'header' },
        }),
      ]),
    );
    expect(result.diagnostics).toHaveLength(3);
    expect(result.diagnostics).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'get', parameter: { name: 'q', in: 'query' } }),
      ]),
    );
  });

  it('uses typed scalar equality and ignores changed or already invalid examples', () => {
    const before = doc({
      '/x': {
        get: {
          parameters: [
            param('typed', { values: ['1', 1], type: '' }),
            param('changed', { values: [2, 2] }),
            param('old', { values: [3, 3], unique: true }),
          ],
        },
      },
    });
    const after = doc({
      '/x': {
        get: {
          parameters: [
            param('typed', { values: ['1', 1], type: '', unique: true }),
            param('changed', { values: [2, 3], unique: true }),
            param('old', { values: [3, 3], unique: true }),
          ],
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('handles named examples, repaired examples, duplicate names, and unsupported members', () => {
    const namedBefore = doc({
      '/x': {
        get: {
          parameters: [param('q', { values: ['s', 's'], type: 'string', exampleName: 'demo' })],
        },
      },
    });
    const namedAfter = doc({
      '/x': {
        get: {
          parameters: [
            param('q', { values: ['s', 's'], type: 'string', unique: true, exampleName: 'demo' }),
          ],
        },
      },
    });
    expect(compare(namedBefore, namedAfter).diagnostics).toHaveLength(2);
    const repaired = doc({
      '/x': {
        get: { parameters: [param('q', { values: ['s', 't'], type: 'string', unique: true })] },
      },
    });
    expect(compare(namedBefore, repaired).diagnostics).toEqual([]);
    const duplicate = doc({
      '/x': {
        get: { parameters: [param('q', { values: [1, 1] }), param('q', { values: [2, 2] })] },
      },
    });
    expect(compare(duplicate, repaired)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_UNIQUE_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const unsupported = doc({
      '/x': {
        get: {
          parameters: [
            {
              ...param('q', { values: [1, 1] }),
              schema: { ...param('q', { values: [1, 1] }).schema, description: 'unsupported' },
            },
          ],
        },
      },
    });
    expect(compare(unsupported, repaired).status).toBe('inconclusive');
    const unsupportedExample = doc({
      '/x': {
        get: {
          parameters: [
            {
              ...param('q', { values: [1, 1] }),
              examples: { demo: { value: [1, 1], summary: 'extra' } },
            },
          ],
        },
      },
    });
    expect(compare(unsupportedExample, repaired).status).toBe('inconclusive');
  });

  it('does not echo example values and rejects unsupported object members', () => {
    const result = compare(
      doc({ '/x': { get: { parameters: [param('secret', { values: ['private', 'private'] })] } } }),
      doc({
        '/x': {
          get: { parameters: [param('secret', { values: ['private', 'private'], unique: true })] },
        },
      }),
    );
    expect(JSON.stringify(result)).not.toContain('private');
    expect(
      compare(
        doc({ '/x': { get: { parameters: [param('q', { values: [1, 1], exampleName: 'e' })] } } }),
        doc({ '/x': { get: { parameters: [param('q', { values: [1, 1], unique: true })] } } }),
      ).diagnostics,
    ).toHaveLength(1);
  });
});
