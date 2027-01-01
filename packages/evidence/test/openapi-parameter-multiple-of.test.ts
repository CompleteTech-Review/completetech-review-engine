import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
  compareOpenApiParameterMultipleOf,
} from '../src/openapi-parameter-multiple-of.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const numberParam = (
  name: string,
  schema: Record<string, unknown>,
  where: 'query' | 'path' | 'header' | 'cookie' = 'query',
  required?: boolean,
) => ({
  name,
  in: where,
  ...(required !== undefined ? { required } : where === 'path' ? { required: true } : {}),
  schema,
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterMultipleOf(before, after);

describe('offline OpenAPI parameter multipleOf comparison', () => {
  it('reports added multipleOf constraint with an exact counterexample', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [numberParam('weight', { type: 'number' })],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [numberParam('weight', { type: 'number', multipleOf: 0.5 })],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'added-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'weight', in: 'query' },
          before: null,
          after: '0.5',
          counterexample: '0.25',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats removal and exact dividing relaxation as compatible with no diagnostics', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('removedStep', { type: 'number', multipleOf: 2 }),
            numberParam('decimalStep', { type: 'number', multipleOf: 0.3 }),
            numberParam('expStep', { type: 'number', multipleOf: 1.5e-3 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('removedStep', { type: 'number' }),
            // 0.3 / 0.1 === 3 exactly, even though IEEE-754 (0.3 % 0.1) !== 0.
            numberParam('decimalStep', { type: 'number', multipleOf: 0.1 }),
            // 1.5e-3 / 2.5e-4 === 6 exactly.
            numberParam('expStep', { type: 'number', multipleOf: 2.5e-4 }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats identical multipleOf written with equivalent exponent as unchanged', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [numberParam('ratio', { type: 'number', multipleOf: 0.001 })],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [numberParam('ratio', { type: 'number', multipleOf: 1e-3 })],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports nondividing replacement and tighter fractional steps with exact counterexamples', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('coarse', { type: 'number', multipleOf: 0.5 }),
            numberParam('tiny', { type: 'number', multipleOf: 1.5e-3 }),
            numberParam('wider', { type: 'number', multipleOf: 2 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('coarse', { type: 'number', multipleOf: 0.2 }),
            numberParam('tiny', { type: 'number', multipleOf: 4e-4 }),
            numberParam('wider', { type: 'number', multipleOf: 6 }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'coarse', in: 'query' },
          before: '0.5',
          after: '0.2',
          counterexample: '0.5',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'tiny', in: 'query' },
          before: '0.0015',
          after: '0.0004',
          counterexample: '0.0015',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'wider', in: 'query' },
          before: '2',
          after: '6',
          counterexample: '2',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('resolves path-level inheritance and operation-level overrides before comparing', () => {
    const before = doc({
      '/items': {
        parameters: [numberParam('step', { type: 'number', multipleOf: 0.5 })],
        get: {
          parameters: [numberParam('step', { type: 'number', multipleOf: 2 })],
        },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [numberParam('step', { type: 'number', multipleOf: 1 })],
        get: {
          parameters: [numberParam('step', { type: 'number', multipleOf: 0.5 })],
        },
        post: {},
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'post',
          parameter: { name: 'step', in: 'query' },
          before: '0.5',
          after: '1',
          counterexample: '0.5',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches header names case-insensitively and distinguishes identical names across locations', () => {
    const before = doc({
      '/items/{scale}': {
        get: {
          parameters: [
            numberParam('X-Scale', { type: 'number', multipleOf: 0.5 }, 'header'),
            numberParam('scale', { type: 'number', multipleOf: 0.5 }, 'path', true),
            numberParam('scale', { type: 'number', multipleOf: 0.5 }, 'query'),
            numberParam('scale', { type: 'number', multipleOf: 0.5 }, 'cookie'),
            numberParam('Scale', { type: 'number', multipleOf: 0.5 }, 'query'),
          ],
        },
      },
    });
    const after = doc({
      '/items/{scale}': {
        get: {
          parameters: [
            numberParam('x-scale', { type: 'number', multipleOf: 1 }, 'header'),
            numberParam('scale', { type: 'number', multipleOf: 0.5 }, 'path', true),
            numberParam('scale', { type: 'number', multipleOf: 0.25 }, 'query'),
            numberParam('scale', { type: 'number', multipleOf: 0.3 }, 'cookie'),
            numberParam('Scale', { type: 'number', multipleOf: 1.5 }, 'query'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items/{scale}',
          method: 'get',
          parameter: { name: 'scale', in: 'cookie' },
          before: '0.5',
          after: '0.3',
          counterexample: '0.5',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items/{scale}',
          method: 'get',
          parameter: { name: 'x-scale', in: 'header' },
          before: '0.5',
          after: '1',
          counterexample: '0.5',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items/{scale}',
          method: 'get',
          parameter: { name: 'Scale', in: 'query' },
          before: '0.5',
          after: '1.5',
          counterexample: '0.5',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reserved headers while still comparing same-name query parameters', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            { name: 'Authorization', in: 'header', schema: { $ref: '#/components/schemas/Auth' } },
            numberParam('Authorization', { type: 'number', multipleOf: 1 }, 'query'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            { name: 'authorization', in: 'header', schema: { type: 'string' } },
            numberParam('Authorization', { type: 'number', multipleOf: 2 }, 'query'),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'Authorization', in: 'query' },
          before: '1',
          after: '2',
          counterexample: '1',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports explicit uncertainty for integer domains, bounds and enums', () => {
    const cases: Array<{
      name: string;
      beforeSchema: Record<string, unknown>;
      afterSchema: Record<string, unknown>;
      reason: 'integer-domain' | 'bounded-domain' | 'enum-domain';
    }> = [
      {
        name: 'integer domain',
        beforeSchema: { type: 'integer', multipleOf: 2 },
        afterSchema: { type: 'integer', multipleOf: 4 },
        reason: 'integer-domain',
      },
      {
        name: 'minimum bound',
        beforeSchema: { type: 'number', minimum: 0, multipleOf: 0.5 },
        afterSchema: { type: 'number', minimum: 0, multipleOf: 1 },
        reason: 'bounded-domain',
      },
      {
        name: 'exclusiveMaximum bound',
        beforeSchema: { type: 'number', exclusiveMaximum: 10, multipleOf: 1 },
        afterSchema: { type: 'number', exclusiveMaximum: 10, multipleOf: 2 },
        reason: 'bounded-domain',
      },
      {
        name: 'enum constraint',
        beforeSchema: { type: 'number', enum: [2, 4, 6], multipleOf: 1 },
        afterSchema: { type: 'number', enum: [2, 4, 6], multipleOf: 2 },
        reason: 'enum-domain',
      },
      {
        name: 'const constraint',
        beforeSchema: { type: 'number', const: 4, multipleOf: 1 },
        afterSchema: { type: 'number', const: 4, multipleOf: 2 },
        reason: 'enum-domain',
      },
    ];

    for (const c of cases) {
      const before = doc({
        '/items': { get: { parameters: [numberParam('n', c.beforeSchema)] } },
      });
      const after = doc({
        '/items': { get: { parameters: [numberParam('n', c.afterSchema)] } },
      });
      expect(compare(before, after), c.name).toEqual({
        validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
        status: 'inconclusive',
        diagnostics: [
          {
            code: 'inconclusive-parameter-multiple-of',
            path: '/items',
            method: 'get',
            parameter: { name: 'n', in: 'query' },
            reason: c.reason,
            evidenceLevel: 'static_tool',
          },
        ],
      });
    }
  });

  it('skips unchanged non-numeric primitive parameters while checking numeric ones', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('label', { type: 'string' }),
            numberParam('active', { type: 'boolean' }),
            numberParam('amount', { type: 'number', multipleOf: 0.5 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('label', { type: 'string' }),
            numberParam('active', { type: 'boolean' }),
            numberParam('amount', { type: 'number', multipleOf: 1 }),
          ],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'amount', in: 'query' },
          before: '0.5',
          after: '1',
          counterexample: '0.5',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('excludes body comparisons, remote references and malformed/incomplete inputs', () => {
    const valid = doc({
      '/items': { get: { parameters: [numberParam('n', { type: 'number', multipleOf: 1 })] } },
    });

    const invalidCases: unknown[] = [
      null,
      'not-an-object',
      { openapi: '2.0', paths: {} },
      { openapi: '3.0.3' },
      doc({
        '/items': {
          get: {
            parameters: [numberParam('n', { type: 'number', multipleOf: 1 })],
            requestBody: {},
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              { name: 'n', in: 'query', schema: { $ref: 'https://example.com/step.json' } },
            ],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'n', in: 'query', schema: { $ref: '#/components/schemas/Step' } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [numberParam('n', { type: 'number', multipleOf: 0 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [numberParam('n', { type: 'number', multipleOf: -2 })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [numberParam('n', { type: 'number', multipleOf: '2' })],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [
              numberParam('n', { type: 'number', multipleOf: 1 }),
              numberParam('n', { type: 'number', multipleOf: 2 }),
            ],
          },
        },
      }),
      doc({
        '/items/{id}': {
          get: {
            parameters: [{ name: 'id', in: 'path', schema: { type: 'number' } }],
          },
        },
      }),
      doc({
        '/items': {
          get: {
            parameters: [{ name: 'n', in: 'query' }],
          },
        },
      }),
    ];

    for (const candidate of invalidCases) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
      expect(compare(candidate, valid)).toEqual({
        validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('produces deterministic output regardless of input ordering and does not mutate inputs', () => {
    const beforeA = doc({
      '/z': {
        post: {
          parameters: [
            numberParam('b', { type: 'number', multipleOf: 0.5 }),
            numberParam('a', { type: 'number', multipleOf: 0.5 }),
          ],
        },
      },
      '/a': {
        get: {
          parameters: [numberParam('k', { type: 'number', multipleOf: 1 })],
        },
      },
    });
    const beforeB = doc({
      '/a': {
        get: {
          parameters: [numberParam('k', { type: 'number', multipleOf: 1 })],
        },
      },
      '/z': {
        post: {
          parameters: [
            numberParam('a', { type: 'number', multipleOf: 0.5 }),
            numberParam('b', { type: 'number', multipleOf: 0.5 }),
          ],
        },
      },
    });
    const after = doc({
      '/a': { get: { parameters: [numberParam('k', { type: 'number', multipleOf: 3 })] } },
      '/z': {
        post: {
          parameters: [
            numberParam('a', { type: 'number', multipleOf: 0.3 }),
            numberParam('b', { type: 'number', multipleOf: 0.7 }),
          ],
        },
      },
    });
    const snapshot = structuredClone(beforeA);
    const resultA = compare(beforeA, after);
    const resultB = compare(beforeB, after);
    expect(resultA).toEqual(resultB);
    expect(
      resultA.diagnostics.map((d) => ('path' in d ? `${d.path}:${d.parameter.name}` : '')),
    ).toEqual(['/a:k', '/z:a', '/z:b']);
    expect(beforeA).toEqual(snapshot);
  });

  it('bounds input and output, rejects cycles, and never echoes sensitive data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');

    expect(
      JSON.stringify(
        compare(doc({ '/a': { get: {} } }), {
          openapi: '3.0.3',
          paths: {},
          secret: 'sensitive data',
        }),
      ),
    ).not.toContain('sensitive data');

    // Output bound: more than 256 tightened parameters caps diagnostics deterministically.
    const manyParamsBefore = Array.from({ length: 260 }, (_, i) =>
      numberParam(`p${String(i).padStart(3, '0')}`, { type: 'number', multipleOf: 1 }),
    );
    const manyParamsAfter = Array.from({ length: 260 }, (_, i) =>
      numberParam(`p${String(i).padStart(3, '0')}`, { type: 'number', multipleOf: 2 }),
    );
    const bounded = compare(
      doc({ '/bulk': { get: { parameters: manyParamsBefore } } }),
      doc({ '/bulk': { get: { parameters: manyParamsAfter } } }),
    );
    expect(bounded.status).toBe('complete');
    expect(bounded.diagnostics).toHaveLength(256);
    expect(bounded.truncated).toBe(true);
  });

  it('ignores removed operations, new operations and dropped or added parameters', () => {
    const before = doc({
      '/removed': { delete: { parameters: [numberParam('x', { type: 'number', multipleOf: 1 })] } },
      '/items': {
        get: {
          parameters: [
            numberParam('dropped', { type: 'number', multipleOf: 1 }),
            numberParam('kept', { type: 'number', multipleOf: 0.5 }),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            numberParam('kept', { type: 'number', multipleOf: 0.25 }),
            numberParam('added', { type: 'number', multipleOf: 5 }),
          ],
        },
        post: {
          parameters: [numberParam('y', { type: 'number', multipleOf: 3 })],
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('supports OpenAPI 3.1 documents', () => {
    const before = doc(
      {
        '/items': {
          get: {
            parameters: [numberParam('step', { type: 'number', multipleOf: 0.25 }, 'cookie')],
          },
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/items': {
          get: { parameters: [numberParam('step', { type: 'number', multipleOf: 0.5 }, 'cookie')] },
        },
      },
      '3.1.0',
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_MULTIPLE_OF_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'tightened-parameter-multiple-of',
          path: '/items',
          method: 'get',
          parameter: { name: 'step', in: 'cookie' },
          before: '0.25',
          after: '0.5',
          counterexample: '0.25',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });
});
