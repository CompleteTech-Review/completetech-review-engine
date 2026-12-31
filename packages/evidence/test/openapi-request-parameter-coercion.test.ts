import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_PARAMETER_COERCION_VERSION,
  compareOpenApiRequestParameterCoercion,
} from '../src/openapi-request-parameter-coercion.js';

const doc = (paths: unknown) => ({
  openapi: '3.1.0',
  info: { title: 'Example', version: '1' },
  paths,
});
const param = (
  type: string,
  minimum: number,
  maximum: number,
  name = 'count',
  where = 'query',
) => ({ name, in: where, schema: { type, minimum, maximum } });
const compare = (a: unknown, b: unknown) => compareOpenApiRequestParameterCoercion(a, b);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_PARAMETER_COERCION_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request parameter numeric domains', () => {
  it('reports a concrete fractional value lost when number becomes integer', () => {
    expect(
      compare(
        doc({ '/items': { get: { parameters: [param('number', 1, 5)] } } }),
        doc({ '/items': { get: { parameters: [param('integer', 1, 5)] } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'lost-noninteger',
        path: '/items',
        method: 'get',
        parameter: { name: 'count', in: 'query' },
        example: 1.5,
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('reports bound changes separately and finds a fractional value only in the shared bounds', () => {
    expect(
      compare(
        doc({ '/items': { get: { parameters: [param('number', -4, 8)] } } }),
        doc({ '/items': { get: { parameters: [param('integer', -2, 5)] } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'changed-numeric-bounds',
        path: '/items',
        method: 'get',
        parameter: { name: 'count', in: 'query' },
        oldRange: { minimum: -4, maximum: 8 },
        newRange: { minimum: -2, maximum: 5 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'lost-noninteger',
        path: '/items',
        method: 'get',
        parameter: { name: 'count', in: 'query' },
        example: -1.5,
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('does not claim type loss for singleton integral ranges or reversed type changes', () => {
    const singleton = compare(
      doc({ '/x': { get: { parameters: [param('number', 3, 3)] } } }),
      doc({ '/x': { get: { parameters: [param('integer', 3, 3)] } } }),
    );
    expect(singleton).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compare(
        doc({ '/x': { get: { parameters: [param('integer', -5, -1)] } } }),
        doc({ '/x': { get: { parameters: [param('number', -5, -1)] } } }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });
  it('handles inherited parameters and operation overrides using the established matching rules', () => {
    const before = doc({
      '/x': {
        parameters: [param('number', 0, 4, 'n')],
        get: { parameters: [param('integer', 0, 4, 'n')] },
        post: {},
      },
    });
    const after = doc({
      '/x': {
        parameters: [param('integer', 0, 4, 'n')],
        get: { parameters: [param('number', 0, 4, 'n')] },
        post: {},
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'lost-noninteger',
        path: '/x',
        method: 'post',
        parameter: { name: 'n', in: 'query' },
        example: 0.5,
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('handles empty intersections, negative ranges, and unchanged controls', () => {
    expect(
      compare(
        doc({ '/x': { get: { parameters: [param('number', 0, 2)] } } }),
        doc({ '/x': { get: { parameters: [param('integer', 3, 5)] } } }),
      ).diagnostics,
    ).toMatchObject([{ code: 'changed-numeric-bounds' }]);
    expect(
      compare(
        doc({ '/x': { get: { parameters: [param('number', -4, -2)] } } }),
        doc({ '/x': { get: { parameters: [param('integer', -4, -2)] } } }),
      ).diagnostics,
    ).toMatchObject([{ code: 'lost-noninteger', example: -3.5 }]);
    expect(
      compare(
        doc({ '/x': { get: { parameters: [param('number', -2, 4)] } } }),
        doc({ '/x': { get: { parameters: [param('number', -2, 4)] } } }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });
  it('is inconclusive for references, enums, multipleOf, imprecise endpoints, or unsupported serialization', () => {
    for (const schema of [
      { type: 'number', minimum: 0, maximum: 4, $ref: '#/components/schemas/N' },
      { type: 'number', minimum: 0, maximum: 4, enum: [1, 2] },
      { type: 'number', minimum: 0, maximum: 4, multipleOf: 0.5 },
      {
        type: 'number',
        minimum: Number.MAX_SAFE_INTEGER + 1,
        maximum: Number.MAX_SAFE_INTEGER + 3,
      },
    ]) {
      expect(
        compare(
          doc({ '/x': { get: { parameters: [{ name: 'n', in: 'query', schema }] } } }),
          doc({ '/x': { get: { parameters: [param('integer', 0, 4, 'n')] } } }),
        ),
      ).toEqual(inconclusive);
    }
    const unsupported = { ...param('number', 0, 4, 'n'), style: 'deepObject' };
    expect(
      compare(
        doc({ '/x': { get: { parameters: [unsupported] } } }),
        doc({ '/x': { get: { parameters: [param('integer', 0, 4, 'n')] } } }),
      ),
    ).toEqual(inconclusive);
  });
});
