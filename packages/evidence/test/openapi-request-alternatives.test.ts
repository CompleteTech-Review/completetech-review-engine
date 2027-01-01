import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_ALTERNATIVES_VERSION,
  compareOpenApiRequestAlternatives,
} from '../src/openapi-request-alternatives.js';

const schemas = { A: {}, B: {}, C: {}, D: {} };
const schema = (...names: string[]) => ({
  oneOf: names.map((name) => ({ $ref: `#/components/schemas/${name}` })),
});
const doc = (paths: unknown, components: unknown = { schemas }) => ({
  openapi: '3.0.3',
  paths,
  components,
});
const operation = (value: unknown) => ({
  requestBody: { content: { 'application/json': { schema: value } } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestAlternatives(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_REQUEST_ALTERNATIVES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI request alternatives', () => {
  it('ignores reordering and added choices while reporting each removed reference', () => {
    expect(
      compare(
        doc({ '/items': { post: operation(schema('A', 'B')) } }),
        doc({ '/items': { post: operation(schema('C', 'B', 'A')) } }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_ALTERNATIVES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compare(
        doc({ '/items': { post: operation(schema('A', 'B', 'C')) } }),
        doc({ '/items': { post: operation(schema('C', 'D')) } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'removed-request-alternative',
        path: '/items',
        method: 'post',
        schema: 'A',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-request-alternative',
        path: '/items',
        method: 'post',
        schema: 'B',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports removed choices on retained operations, including replacement', () => {
    expect(
      compare(
        doc({ '/items': { post: operation(schema('A', 'B')) } }),
        doc({ '/items': { post: operation(schema('C')) } }),
      ).diagnostics,
    ).toMatchObject([{ schema: 'A' }, { schema: 'B' }]);
  });

  it('keeps exact method and path identities separate when components are shared', () => {
    const before = doc({
      '/z': { post: operation(schema('B', 'A')), put: operation(schema('A', 'C')) },
      '/a': { post: operation(schema('A', 'D')) },
      '/gone': { post: operation(schema('A', 'B')) },
    });
    const after = doc({
      '/a': { post: operation(schema('D')) },
      '/z': { put: operation(schema('C')), post: operation(schema('A')) },
      '/new': { post: operation(schema('A')) },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      { path: '/a', method: 'post', schema: 'A' },
      { path: '/z', method: 'put', schema: 'A' },
      { path: '/z', method: 'post', schema: 'B' },
    ]);
  });

  it('returns inconclusive for duplicate branches, missing or malformed local targets', () => {
    const valid = doc({ '/items': { post: operation(schema('A', 'B')) } });
    const invalid = [
      doc({ '/items': { post: operation(schema('A', 'A')) } }),
      doc({ '/items': { post: operation(schema('A', 'Missing')) } }),
      doc(
        { '/items': { post: operation({ oneOf: [{ $ref: '#/components/schemas/A~2' }] }) } },
        { schemas: { A: {} } },
      ),
      doc({ '/items': { post: operation({ oneOf: [{ $ref: 'https://example.test/schema' }] }) } }),
      doc({ '/items': { post: operation({ oneOf: [{ $ref: '#/components/parameters/A' }] }) } }),
    ];
    for (const candidate of invalid) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('treats discriminator mappings and mixed inline alternatives as unsupported', () => {
    const valid = doc({ '/items': { post: operation(schema('A', 'B')) } });
    for (const candidate of [
      doc({
        '/items': {
          post: operation({
            ...schema('A', 'B'),
            discriminator: { propertyName: 'kind', mapping: { cat: '#/components/schemas/A' } },
          }),
        },
      }),
      doc({ '/items': { post: operation({ oneOf: [{ $ref: '#/components/schemas/A' }, {}] }) } }),
      doc({
        '/items': {
          post: operation({ oneOf: [{ $ref: '#/components/schemas/A' }], type: 'object' }),
        },
      }),
    ]) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects ambiguous duplicate JSON media keys', () => {
    const ambiguous = doc({
      '/items': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: schema('A', 'B') },
              'Application/JSON': { schema: schema('A', 'B') },
            },
          },
        },
      },
    });
    const valid = doc({ '/items': { post: operation(schema('A', 'B')) } });
    expect(compare(ambiguous, valid)).toEqual(inconclusive);
  });

  it('ignores absent or non-oneOf request schemas and is deterministic without mutation', () => {
    const before = doc({ '/items': { post: operation(schema('A', 'B')) } });
    const after = doc({ '/items': { post: operation(schema('A')) } });
    const snapshot = structuredClone(before);
    expect(compare(before, after)).toEqual(compare(structuredClone(before), after));
    expect(before).toEqual(snapshot);
    expect(
      compare(
        { openapi: '3.0.3', paths: { '/items': { post: {} } } },
        { openapi: '3.0.3', paths: { '/items': { post: operation({ type: 'object' }) } } },
      ).diagnostics,
    ).toEqual([]);
  });
});
