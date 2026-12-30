import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_TYPES_VERSION,
  compareOpenApiParameterTypes,
} from '../src/openapi-parameter-types.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const param = (name: string, type: string, where = 'query') => ({
  name,
  in: where,
  schema: { type },
});
const compare = (before: unknown, after: unknown) => compareOpenApiParameterTypes(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_TYPES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter type changes', () => {
  it('reports primitive type changes with static tool evidence', () => {
    expect(
      compare(
        doc({ '/items': { get: { parameters: [param('count', 'integer')] } } }),
        doc({ '/items': { get: { parameters: [param('count', 'string')] } } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_TYPES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-parameter-type',
          path: '/items',
          method: 'get',
          parameter: { name: 'count', in: 'query' },
          oldType: 'integer',
          newType: 'string',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches inherited parameters by location and name and applies operation overrides', () => {
    const before = doc({
      '/items': {
        parameters: [param('mode', 'string'), param('format', 'integer', 'header')],
        get: { parameters: [param('mode', 'boolean')] },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [param('mode', 'number'), param('format', 'string', 'header')],
        get: { parameters: [param('mode', 'boolean')] },
        post: {},
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'changed-parameter-type',
        path: '/items',
        method: 'get',
        parameter: { name: 'format', in: 'header' },
        oldType: 'integer',
        newType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-type',
        path: '/items',
        method: 'post',
        parameter: { name: 'format', in: 'header' },
        oldType: 'integer',
        newType: 'string',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-parameter-type',
        path: '/items',
        method: 'post',
        parameter: { name: 'mode', in: 'query' },
        oldType: 'string',
        newType: 'number',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps same-name query and header parameters distinct and matches header names case-insensitively', () => {
    const before = doc({
      '/items': {
        get: { parameters: [param('format', 'string'), param('Format', 'integer', 'header')] },
      },
    });
    const after = doc({
      '/items': {
        get: { parameters: [param('format', 'boolean'), param('FORMAT', 'number', 'header')] },
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { parameter: { name: 'FORMAT', in: 'header' }, oldType: 'integer', newType: 'number' },
      { parameter: { name: 'format', in: 'query' }, oldType: 'string', newType: 'boolean' },
    ]);
  });

  it('returns stable diagnostics when operation and parameter lists are reordered', () => {
    const first = doc({
      '/z': { post: { parameters: [param('z', 'string'), param('a', 'integer')] } },
      '/a': { get: { parameters: [param('p', 'boolean')] } },
    });
    const reordered = doc({
      '/a': { get: { parameters: [param('p', 'boolean')] } },
      '/z': { post: { parameters: [param('a', 'integer'), param('z', 'string')] } },
    });
    const after = doc({
      '/z': { post: { parameters: [param('z', 'number'), param('a', 'string')] } },
      '/a': { get: { parameters: [param('p', 'integer')] } },
    });
    expect(compare(first, after)).toEqual(compare(reordered, after));
  });

  it('treats references, content alternatives and complex schemas conservatively', () => {
    const valid = doc({ '/items': { get: { parameters: [param('value', 'string')] } } });
    const unsupported = [
      { name: 'value', in: 'query', schema: { $ref: '#/components/schemas/Value' } },
      { name: 'value', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
      { name: 'value', in: 'query', schema: { type: 'string', format: 'date' } },
      {
        name: 'value',
        in: 'query',
        content: { 'application/json': { schema: { type: 'string' } } },
      },
    ];
    for (const parameter of unsupported) {
      expect(compare(valid, doc({ '/items': { get: { parameters: [parameter] } } }))).toEqual(
        inconclusive,
      );
    }
  });

  it('does not report requiredness changes or additions and removals', () => {
    const before = doc({
      '/items': { get: { parameters: [{ ...param('value', 'string'), required: false }] } },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [{ ...param('value', 'string'), required: true }, param('new', 'boolean')],
        },
      },
      '/new': { get: { parameters: [param('x', 'integer')] } },
    });
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });
});
