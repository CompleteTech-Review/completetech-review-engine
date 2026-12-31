import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_NULLABILITY_VERSION,
  compareOpenApiParameterNullability,
} from '../src/openapi-parameter-nullability.js';

const parameter = (name: string, location = 'query', nullable: unknown = true) => ({
  name,
  in: location,
  ...(location === 'path' ? { required: true } : {}),
  schema: { type: 'string', ...(nullable === undefined ? {} : { nullable }) },
});
const operation = (parameters: unknown[] = []) => ({ parameters });
const doc = (paths: unknown, version = '3.0.3') => ({ openapi: version, paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterNullability(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_NULLABILITY_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter nullability regression', () => {
  it('reports retained parameters that become non-nullable, including default false, in stable order', () => {
    expect(
      compare(
        doc({
          '/z': { post: operation([parameter('maybe')]) },
          '/a': { get: operation([parameter('id', 'path')]) },
        }),
        doc({
          '/z': { post: operation([{ ...parameter('maybe'), schema: { type: 'string' } }]) },
          '/a': {
            get: operation([
              { ...parameter('id', 'path'), schema: { type: 'integer', nullable: false } },
            ]),
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_NULLABILITY_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'parameter-no-longer-nullable',
          path: '/a',
          method: 'get',
          parameter: { name: 'id', in: 'path' },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'parameter-no-longer-nullable',
          path: '/z',
          method: 'post',
          parameter: { name: 'maybe', in: 'query' },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('merges path parameters with operation overrides and scopes by method', () => {
    const before = doc({
      '/x': {
        parameters: [parameter('inherited'), parameter('replace'), parameter('X-Trace', 'header')],
        get: operation([parameter('local'), parameter('Replace'), parameter('x-trace', 'header')]),
        post: operation(),
      },
    });
    const after = doc({
      '/x': {
        parameters: [
          parameter('inherited', 'query', false),
          parameter('replace', 'query', false),
          parameter('X-Trace', 'header', false),
        ],
        get: operation([
          { ...parameter('local'), schema: { type: 'string' } },
          { ...parameter('Replace'), schema: { type: 'string' } },
          { ...parameter('x-trace', 'header'), schema: { type: 'string' } },
        ]),
        post: operation(),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { method: 'get', parameter: { name: 'x-trace', in: 'header' } },
      { method: 'get', parameter: { name: 'Replace', in: 'query' } },
      { method: 'get', parameter: { name: 'inherited', in: 'query' } },
      { method: 'get', parameter: { name: 'local', in: 'query' } },
      { method: 'get', parameter: { name: 'replace', in: 'query' } },
      { method: 'post', parameter: { name: 'X-Trace', in: 'header' } },
      { method: 'post', parameter: { name: 'inherited', in: 'query' } },
      { method: 'post', parameter: { name: 'replace', in: 'query' } },
    ]);
  });

  it('pairs exact identity, distinguishes omission, and ignores relaxations and changes to default false', () => {
    const before = doc({
      '/x': {
        get: operation([
          parameter('p'),
          parameter('same', 'header'),
          parameter('relax', 'cookie', false),
        ]),
      },
    });
    const after = doc({
      '/x': {
        get: operation([
          { ...parameter('p'), schema: { type: 'string' } },
          { ...parameter('same', 'query'), schema: { type: 'string' } },
          parameter('relax', 'cookie'),
          parameter('added'),
        ]),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([{ parameter: { name: 'p' } }]);
  });

  it('returns inconclusive for references, unsupported schemas, malformed parameters and duplicate identities', () => {
    const valid = doc({ '/x': { get: operation([parameter('p')]) } });
    const candidates = [
      doc({
        '/x': {
          get: operation([{ name: 'p', in: 'query', schema: { $ref: '#/components/schemas/P' } }]),
        },
      }),
      doc({
        '/x': {
          get: operation([
            { name: 'p', in: 'query', schema: { type: 'string', nullable: true, minLength: 1 } },
          ]),
        },
      }),
      doc({ '/x': { get: operation([parameter('p'), parameter('p')]) } }),
      doc({
        '/x': { get: operation([parameter('X-Trace', 'header'), parameter('x-trace', 'header')]) },
      }),
      doc({ '/x': { get: operation([{ ...parameter('p'), required: 'yes' }]) } }),
      doc({ '/x': { get: operation([parameter('p')]) } }, '3.1.0'),
    ];
    for (const candidate of candidates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('treats omitted optional parameters as distinct from explicit nullability and enforces input bounds', () => {
    expect(
      compare(
        doc({ '/x': { get: operation([parameter('p')]) } }),
        doc({ '/x': { get: operation() } }),
      ).diagnostics,
    ).toEqual([]);
    let nested: unknown = null;
    for (let i = 0; i < 13; i++) nested = [nested];
    expect(() => compare(nested, doc({}))).toThrow('invalid or oversized input');
  });
});
