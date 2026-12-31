import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseHeaderRequiredValues as compare } from '../src/openapi-response-header-required-values.js';

const doc = (values: unknown, name = 'X-Mode', required: unknown = true) => ({
  openapi: '3.1.0',
  info: { title: 'API', version: '1' },
  paths: {
    '/items': {
      get: {
        responses: {
          '200': { description: 'ok', headers: { [name]: { required, schema: values } } },
        },
      },
    },
  },
});
const schema = (enumValues: unknown) => ({ type: 'string', enum: enumValues });
const expectation = {
  path: '/items',
  method: 'get' as const,
  status: '200',
  header: 'x-mode',
  allowedValues: ['safe'],
};
const result = (before: unknown, after: unknown, e = [expectation]) => compare(before, after, e);

describe('required response header consumer values', () => {
  it('reports newly unsupported values separately from pre-existing unsupported values', () => {
    expect(
      result(doc(schema(['safe', 'legacy'])), doc(schema(['new', 'safe', 'legacy']))).diagnostics,
    ).toEqual([
      {
        code: 'unsupported-required-response-header-values',
        path: '/items',
        method: 'get',
        status: '200',
        header: 'x-mode',
        preExistingValues: ['legacy'],
        newlyUnsupportedValues: ['new'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('does not report enum reordering, consumer supersets, optional or changed-requiredness headers', () => {
    expect(
      result(doc(schema(['safe', 'legacy'])), doc(schema(['legacy', 'safe'])), [
        { ...expectation, allowedValues: ['safe', 'legacy'] },
      ]).diagnostics,
    ).toEqual([]);
    expect(
      result(doc(schema(['safe', 'other'])), doc(schema(['safe', 'other'])), [
        { ...expectation, allowedValues: ['safe', 'other', 'extra'] },
      ]).diagnostics,
    ).toEqual([]);
    expect(
      result(doc(schema(['safe'])), doc(schema(['new']), 'X-Mode', false)).diagnostics,
    ).toEqual([]);
  });
  it('matches status, method and header name case insensitively, while sharing names across statuses', () => {
    const before = {
      openapi: '3.1.0',
      paths: {
        '/items': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                headers: { 'X-Mode': { required: true, schema: schema(['safe']) } },
              },
              '201': {
                description: 'created',
                headers: { 'X-Mode': { required: true, schema: schema(['safe']) } },
              },
            },
          },
        },
      },
    };
    const after = structuredClone(before);
    after.paths['/items'].get.responses['201'].headers['X-Mode'] = {
      required: true,
      schema: schema(['unsafe', 'safe']),
    };
    const out = compare(before, after, [{ ...expectation, header: 'X-MODE', status: '201' }]);
    expect(out.diagnostics).toMatchObject([{ status: '201', newlyUnsupportedValues: ['unsafe'] }]);
  });
  it('treats conflicting case variants and malformed consumer declarations as inconclusive', () => {
    const conflict = doc(schema(['safe']));
    conflict.paths['/items'].get.responses['200'].headers['x-mode'] = {
      required: true,
      schema: schema(['safe']),
    };
    expect(result(doc(schema(['safe'])), conflict).status).toBe('inconclusive');
    expect(
      compare(doc(schema(['safe'])), doc(schema(['safe'])), [{ ...expectation, allowedValues: [] }])
        .status,
    ).toBe('inconclusive');
  });
  it('ignores unconstrained or unresolved schemas and handles exact value boundaries', () => {
    expect(result(doc({ type: 'string' }), doc(schema(['safe', 'unsafe']))).diagnostics).toEqual(
      [],
    );
    expect(result(doc(schema(['safe'])), doc({ $ref: '#/components/schemas/Mode' })).status).toBe(
      'complete',
    );
    expect(result(doc(schema(['safe'])), doc(schema(['safe', 'safe']))).status).toBe('complete');
    expect(
      result(doc(schema(['safe'])), doc(schema(['safe', 'unsafe']))).diagnostics,
    ).toMatchObject([{ newlyUnsupportedValues: ['unsafe'] }]);
  });
  it('is deterministic under enum and expectation permutations', () => {
    const a = result(doc(schema(['z', 'safe', 'a'])), doc(schema(['z', 'safe', 'a', 'new'])));
    const b = result(doc(schema(['a', 'z', 'safe'])), doc(schema(['new', 'a', 'safe', 'z'])), [
      { ...expectation },
    ]);
    expect(a).toEqual(b);
  });
  it('accepts exact string and array limits and rejects values beyond them', () => {
    const edge = 'x'.repeat(512);
    expect(result(doc(schema([edge])), doc(schema([edge, 'new']))).diagnostics).toMatchObject([
      { newlyUnsupportedValues: ['new'] },
    ]);
    expect(() => result(doc(schema(['safe'])), doc(schema(['safe', 'x'.repeat(513)])))).toThrow(
      'invalid or oversized input',
    );
    const thousand = Array.from({ length: 1000 }, (_, i) => `value-${i}`);
    expect(
      result(doc(schema(thousand)), doc(schema(thousand)), [
        { ...expectation, allowedValues: thousand },
      ]).diagnostics,
    ).toEqual([]);
    expect(() =>
      result(
        doc(schema(['safe'])),
        doc(schema(Array.from({ length: 1001 }, (_, i) => `value-${i}`))),
      ),
    ).toThrow('invalid or oversized input');
  });
});
