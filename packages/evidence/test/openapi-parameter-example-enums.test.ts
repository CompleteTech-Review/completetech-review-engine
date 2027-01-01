import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION,
  compareOpenApiParameterExampleEnums,
} from '../src/openapi-parameter-example-enums.js';

const doc = (paths: unknown) => ({
  openapi: '3.0.3',
  info: { title: 'Example', version: '1' },
  paths,
});
const param = (
  name: string,
  values: (string | number | boolean | null)[],
  examples: Record<string, unknown> = {},
  where = 'query',
) => ({ name, in: where, schema: { type: typeof values[0], enum: values }, ...examples });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterExampleEnums(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter examples outside scalar enums', () => {
  it('reports retained direct and named inline examples with distinct identities', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            param('direct', ['fast', 'slow'], { example: 'slow' }),
            param('named', ['fast', 'slow'], {
              examples: { legacy: { value: 'slow' }, current: { value: 'fast' } },
            }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            param('direct', ['fast'], { example: 'slow' }),
            param('named', ['fast'], {
              examples: { legacy: { value: 'slow' }, current: { value: 'fast' } },
            }),
          ],
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-example-outside-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'direct', in: 'query' },
          example: { kind: 'direct' },
          value: 'slow',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'parameter-example-outside-enum',
          path: '/items',
          method: 'get',
          parameter: { name: 'named', in: 'query' },
          example: { kind: 'named', name: 'legacy' },
          value: 'slow',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('applies inherited parameters and operation overrides by name and location', () => {
    const before = doc({
      '/items': {
        parameters: [
          param('mode', ['old', 'new'], { example: 'old' }),
          param('mode', ['x', 'y'], {}, 'header'),
        ],
        get: { parameters: [param('mode', ['new'], { example: 'new' })] },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [
          param('mode', ['new'], { example: 'old' }),
          param('mode', ['x'], {}, 'header'),
        ],
        get: { parameters: [param('mode', ['new'], { example: 'new' })] },
        post: {},
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'parameter-example-outside-enum',
        path: '/items',
        method: 'post',
        parameter: { name: 'mode', in: 'query' },
        example: { kind: 'direct' },
        value: 'old',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('uses exact typed equality and ignores examples changed to valid values', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                param('count', [1, 2], { example: 2 }),
                param('code', ['1', '2'], { example: '2' }),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [
                param('count', [1], { example: 1 }),
                param('code', ['1'], { example: '1' }),
              ],
            },
          },
        }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ '/items': { get: { parameters: [param('count', [1, 2], { example: 2 })] } } }),
        doc({ '/items': { get: { parameters: [param('count', ['1'], { example: '1' })] } } }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ '/items': { get: { parameters: [param('count', [1, 2], { example: 1 })] } } }),
        doc({ '/items': { get: { parameters: [param('count', ['1'], { example: 1 })] } } }),
      ).diagnostics,
    ).toMatchObject([{ value: 1, parameter: { name: 'count' } }]);
  });

  it('does not report examples already outside the old enum or removed examples', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                param('bad', ['ok'], { example: 'bad' }),
                param('gone', ['ok'], { examples: { gone: { value: 'ok' } } }),
              ],
            },
          },
        }),
        doc({ '/items': { get: { parameters: [param('mode', ['ok'])] } } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_ENUMS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps equal parameter names in different locations separate', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                param('mode', ['a', 'b'], { example: 'b' }, 'query'),
                param('mode', ['x', 'y'], { example: 'y' }, 'header'),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: {
              parameters: [
                param('mode', ['a'], { example: 'b' }, 'query'),
                param('mode', ['x', 'y'], { example: 'y' }, 'header'),
              ],
            },
          },
        }),
      ).diagnostics,
    ).toMatchObject([{ parameter: { name: 'mode', in: 'query' }, value: 'b' }]);
  });

  it('keeps references and ambiguous example declarations inconclusive', () => {
    const base = doc({
      '/items': { get: { parameters: [param('mode', ['a', 'b'], { example: 'b' })] } },
    });
    const cases = [
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'mode', in: 'query', $ref: '#/components/parameters/Mode' }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              param('mode', ['a'], { example: 'b', examples: { named: { value: 'b' } } }),
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              param('mode', ['a'], { examples: { named: { $ref: '#/components/examples/Mode' } } }),
            ],
          },
        },
      }),
    ];
    for (const after of cases) expect(compare(base, after)).toEqual(inconclusive);
  });

  it('bounds input and rejects oversized values', () => {
    expect(() => compare(doc({}), doc({ ['/'.padEnd(514, 'a')]: {} }))).toThrow(
      'invalid or oversized input',
    );
  });
});
