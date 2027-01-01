import { describe, expect, it } from 'vitest';
import { compareOpenApiQueryArrayItems } from '../src/openapi-query-array-items.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', info: {}, paths });
const p = (name: string, type = 'string', extra: Record<string, unknown> = {}) => ({
  name,
  in: 'query',
  schema: { type: 'array', items: { type, ...extra } },
});
const compare = (before: unknown, after: unknown) => compareOpenApiQueryArrayItems(before, after);

describe('OpenAPI query array item domains', () => {
  it('reports unrestricted to restricted item domains and primitive type narrowing', () => {
    expect(
      compare(
        doc({ '/x': { get: { parameters: [p('q')] } } }),
        doc({ '/x': { get: { parameters: [p('q', 'string', { enum: ['b', 'a'] })] } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'narrowed-query-array-items',
        path: '/x',
        method: 'get',
        parameter: { name: 'q', in: 'query' },
        removedDomain: { type: 'string', enumValues: null },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      compare(
        doc({ '/x': { get: { parameters: [p('q', 'number')] } } }),
        doc({ '/x': { get: { parameters: [p('q', 'integer')] } } }),
      ).diagnostics[0],
    ).toMatchObject({ removedDomain: { type: 'number', enumValues: null } });
  });

  it('compares explicit scalar enums by JSON type, ignores order and reports removed values', () => {
    const result = compare(
      doc({ '/x': { get: { parameters: [p('q', 'number', { enum: [1, 2, 3] })] } } }),
      doc({ '/x': { get: { parameters: [p('q', 'number', { enum: [3, 1] })] } } }),
    );
    expect(result.diagnostics[0]).toMatchObject({
      removedDomain: { type: 'number', enumValues: [2] },
    });
    expect(
      compare(
        doc({ '/x': { get: { parameters: [p('q', 'string', { enum: ['1'] })] } } }),
        doc({ '/x': { get: { parameters: [p('q', 'number', { enum: [1] })] } } }),
      ).diagnostics[0],
    ).toMatchObject({ removedDomain: { type: 'string', enumValues: ['1'] } });
    expect(
      compare(
        doc({ '/x': { get: { parameters: [p('q', 'integer', { enum: [1, 2] })] } } }),
        doc({ '/x': { get: { parameters: [p('q', 'integer', { enum: [2, 1] })] } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not report widening and compares only like-for-like serialization', () => {
    expect(
      compare(
        doc({ '/x': { get: { parameters: [p('q', 'integer')] } } }),
        doc({ '/x': { get: { parameters: [p('q', 'number')] } } }),
      ).diagnostics,
    ).toEqual([]);
    const changedStyle = (style: string) => ({ ...p('q', 'string', { enum: ['a'] }), style });
    expect(
      compare(
        doc({ '/x': { get: { parameters: [changedStyle('form')] } } }),
        doc({ '/x': { get: { parameters: [changedStyle('pipeDelimited')] } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('resolves operation overrides by parameter name and location', () => {
    const before = doc({
      '/x': {
        parameters: [p('q', 'string')],
        get: { parameters: [p('q', 'string', { enum: ['a'] })] },
      },
    });
    const after = doc({
      '/x': {
        parameters: [p('q', 'string', { enum: ['b'] })],
        get: { parameters: [p('q', 'string', { enum: ['a'] })] },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('returns inconclusive for duplicate parameters and unsupported references', () => {
    const cases = [
      doc({ '/x': { get: { parameters: [p('q'), p('q')] } } }),
      doc({
        '/x': {
          get: {
            parameters: [{ name: 'q', in: 'query', schema: { $ref: '#/components/schemas/Q' } }],
          },
        },
      }),
      doc({ '/x': { get: { parameters: [p('q', 'string', { enum: ['a', 'a'] })] } } }),
    ];
    for (const candidate of cases)
      expect(compare(candidate, doc({ '/x': { get: { parameters: [p('q')] } } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
  });

  it('sorts diagnostics deterministically', () => {
    const before = doc({
      '/z': { get: { parameters: [p('b'), p('a')] } },
      '/a': { get: { parameters: [p('x')] } },
    });
    const after = doc({
      '/z': {
        get: {
          parameters: [p('b', 'string', { enum: ['b'] }), p('a', 'string', { enum: ['a'] })],
        },
      },
      '/a': { get: { parameters: [p('x', 'string', { enum: ['x'] })] } },
    });
    const diagnostics = compare(before, after).diagnostics;
    expect(
      diagnostics.map((d) => (d.code === 'inconclusive' ? '' : `${d.path}:${d.parameter.name}`)),
    ).toEqual(['/a:x', '/z:a', '/z:b']);
  });
});
