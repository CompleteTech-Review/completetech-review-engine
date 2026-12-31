import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
  compareOpenApiRequestDiscriminatorTargets,
} from '../src/openapi-request-discriminator-targets.js';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const discriminatorSchema = (
  propertyName: string,
  mapping: Record<string, string>,
  oneOfNames: string[],
) => ({
  oneOf: oneOfNames.map(ref),
  discriminator: {
    propertyName,
    mapping,
  },
});

const operation = (schema: unknown, options: { operationId?: string; tags?: string[] } = {}) => ({
  ...(options.operationId !== undefined ? { operationId: options.operationId } : {}),
  ...(options.tags !== undefined ? { tags: options.tags } : {}),
  requestBody: {
    content: {
      'application/json': { schema },
    },
  },
});

const doc = (paths: unknown, schemas: Record<string, unknown> = {}) => ({
  openapi: '3.1.0',
  paths,
  components: { schemas },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiRequestDiscriminatorTargets(before, after);

describe('offline OpenAPI 3.1 request discriminator target delta', () => {
  it('reports changed targets and removed explicit mappings separately with operation and tag identity', () => {
    const schemas = {
      Card: { type: 'object' },
      Bank: { type: 'object' },
      Wallet: { type: 'object' },
    };
    const before = doc(
      {
        '/payments': {
          post: operation(
            discriminatorSchema(
              'kind',
              {
                card: '#/components/schemas/Card',
                bank: '#/components/schemas/Bank',
                wallet: '#/components/schemas/Wallet',
              },
              ['Card', 'Bank', 'Wallet'],
            ),
            { operationId: 'createPayment', tags: ['billing', 'payments'] },
          ),
        },
      },
      schemas,
    );
    const after = doc(
      {
        '/payments': {
          post: operation(
            discriminatorSchema(
              'kind',
              {
                card: '#/components/schemas/Wallet',
                bank: '#/components/schemas/Bank',
              },
              ['Card', 'Bank', 'Wallet'],
            ),
            { operationId: 'createPayment', tags: ['payments', 'billing'] },
          ),
        },
      },
      schemas,
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-request-discriminator-target',
          path: '/payments',
          method: 'post',
          propertyName: 'kind',
          discriminatorValue: 'card',
          beforeTarget: '#/components/schemas/Card',
          afterTarget: '#/components/schemas/Wallet',
          operationId: 'createPayment',
          tags: ['billing', 'payments'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-request-discriminator-mapping',
          path: '/payments',
          method: 'post',
          propertyName: 'kind',
          discriminatorValue: 'wallet',
          beforeTarget: '#/components/schemas/Wallet',
          operationId: 'createPayment',
          tags: ['billing', 'payments'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('still matches exact path and method when tags are renamed and ignores untouched siblings', () => {
    const schemas = { A: { type: 'object' }, B: { type: 'object' }, C: { type: 'object' } };
    const before = doc(
      {
        '/events': {
          post: operation(
            discriminatorSchema(
              'type',
              { a: '#/components/schemas/A', b: '#/components/schemas/B' },
              ['A', 'B'],
            ),
            { operationId: 'postEvent', tags: ['legacy'] },
          ),
          put: operation(
            discriminatorSchema(
              'type',
              { a: '#/components/schemas/A', b: '#/components/schemas/B' },
              ['A', 'B'],
            ),
            { operationId: 'putEvent', tags: ['events'] },
          ),
        },
        '/health': {
          get: { operationId: 'getHealth', tags: ['system'] },
        },
        '/notes': {
          post: operation(
            { type: 'object', properties: { text: { type: 'string' } } },
            {
              operationId: 'createNote',
              tags: ['notes'],
            },
          ),
        },
      },
      schemas,
    );
    const after = doc(
      {
        '/events': {
          post: operation(
            discriminatorSchema(
              'type',
              { a: '#/components/schemas/C', b: '#/components/schemas/B' },
              ['A', 'B', 'C'],
            ),
            { operationId: 'postEvent', tags: ['renamed'] },
          ),
          put: operation(
            discriminatorSchema(
              'type',
              { b: '#/components/schemas/B', a: '#/components/schemas/A' },
              ['B', 'A'],
            ),
            { operationId: 'putEvent', tags: ['renamed-sibling'] },
          ),
        },
        '/health': {
          get: { operationId: 'getHealth', tags: ['ops'] },
        },
        '/notes': {
          post: operation(
            { type: 'object', properties: { text: { type: 'string' } } },
            {
              operationId: 'createNote',
              tags: ['notes-v2'],
            },
          ),
        },
      },
      schemas,
    );

    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-request-discriminator-target',
        path: '/events',
        method: 'post',
        propertyName: 'type',
        discriminatorValue: 'a',
        beforeTarget: '#/components/schemas/A',
        afterTarget: '#/components/schemas/C',
        operationId: 'postEvent',
        tags: ['renamed'],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores reordered oneOf alternatives, reordered mapping keys, and added mappings or operations', () => {
    const schemas = {
      Cat: { type: 'object' },
      Dog: { type: 'object' },
      Bird: { type: 'object' },
    };
    const before = doc(
      {
        '/pets': {
          post: operation(
            discriminatorSchema(
              'species',
              { cat: '#/components/schemas/Cat', dog: '#/components/schemas/Dog' },
              ['Cat', 'Dog'],
            ),
            { tags: ['pets'] },
          ),
        },
      },
      schemas,
    );
    const after = doc(
      {
        '/pets': {
          post: operation(
            discriminatorSchema(
              'species',
              {
                bird: '#/components/schemas/Bird',
                dog: '#/components/schemas/Dog',
                cat: '#/components/schemas/Cat',
              },
              ['Dog', 'Bird', 'Cat'],
            ),
            { tags: ['pets'] },
          ),
          put: operation(
            discriminatorSchema('species', { cat: '#/components/schemas/Cat' }, ['Cat']),
            { tags: ['pets'] },
          ),
        },
      },
      schemas,
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns deterministic ordering regardless of input path, method, tag, and mapping key order', () => {
    const schemas = { A: { type: 'object' }, B: { type: 'object' }, C: { type: 'object' } };
    const beforeA = doc(
      {
        '/z': {
          post: operation(
            discriminatorSchema(
              'k',
              { m2: '#/components/schemas/A', m1: '#/components/schemas/A' },
              ['A', 'B'],
            ),
            { tags: ['z2', 'z1'] },
          ),
        },
        '/a': {
          patch: operation(discriminatorSchema('k', { x: '#/components/schemas/A' }, ['A', 'B']), {
            tags: ['t'],
          }),
        },
      },
      schemas,
    );
    const beforeB = doc(
      {
        '/a': {
          patch: operation(discriminatorSchema('k', { x: '#/components/schemas/A' }, ['B', 'A']), {
            tags: ['t'],
          }),
        },
        '/z': {
          post: operation(
            discriminatorSchema(
              'k',
              { m1: '#/components/schemas/A', m2: '#/components/schemas/A' },
              ['B', 'A'],
            ),
            { tags: ['z1', 'z2'] },
          ),
        },
      },
      schemas,
    );
    const after = doc(
      {
        '/z': {
          post: operation(discriminatorSchema('k', { m2: '#/components/schemas/B' }, ['A', 'B']), {
            tags: ['z2', 'z1'],
          }),
        },
        '/a': {
          patch: operation(
            discriminatorSchema('k', { x: '#/components/schemas/C' }, ['A', 'B', 'C']),
            { tags: ['t'] },
          ),
        },
      },
      schemas,
    );

    const r1 = compare(beforeA, after);
    const r2 = compare(beforeB, after);
    expect(r1).toEqual(r2);
    expect(
      r1.diagnostics.map((d) => ('path' in d ? [d.path, d.method, d.discriminatorValue] : [])),
    ).toEqual([
      ['/a', 'patch', 'x'],
      ['/z', 'post', 'm1'],
      ['/z', 'post', 'm2'],
    ]);
  });

  it('is inconclusive for dangling targets in mapping or oneOf', () => {
    const valid = doc(
      {
        '/items': {
          post: operation(discriminatorSchema('kind', { a: '#/components/schemas/A' }, ['A'])),
        },
      },
      { A: { type: 'object' } },
    );
    const danglingMapping = doc(
      {
        '/items': {
          post: operation(
            discriminatorSchema('kind', { a: '#/components/schemas/Missing' }, ['A']),
          ),
        },
      },
      { A: { type: 'object' } },
    );
    const danglingOneOf = doc(
      {
        '/items': {
          post: operation(
            discriminatorSchema('kind', { a: '#/components/schemas/A' }, ['A', 'Missing']),
          ),
        },
      },
      { A: { type: 'object' } },
    );
    const mappingOutsideOneOf = doc(
      {
        '/items': {
          post: operation(discriminatorSchema('kind', { a: '#/components/schemas/B' }, ['A'])),
        },
      },
      { A: { type: 'object' }, B: { type: 'object' } },
    );

    for (const candidate of [danglingMapping, danglingOneOf, mappingOutsideOneOf]) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('is inconclusive for missing explicit mappings and ambiguous implicit mappings', () => {
    const schemas = { Cat: { type: 'object' }, Dog: { type: 'object' } };
    const valid = doc(
      {
        '/pets': {
          post: operation(
            discriminatorSchema(
              'kind',
              { cat: '#/components/schemas/Cat', dog: '#/components/schemas/Dog' },
              ['Cat', 'Dog'],
            ),
          ),
        },
      },
      schemas,
    );
    const implicitOnly = doc(
      {
        '/pets': {
          post: operation({
            oneOf: [ref('Cat'), ref('Dog')],
            discriminator: { propertyName: 'kind' },
          }),
        },
      },
      schemas,
    );
    const ambiguousImplicit = doc(
      {
        '/pets': {
          post: operation(
            discriminatorSchema(
              'kind',
              { Cat: '#/components/schemas/Dog', Dog: '#/components/schemas/Dog' },
              ['Cat', 'Dog'],
            ),
          ),
        },
      },
      schemas,
    );

    for (const candidate of [implicitOnly, ambiguousImplicit]) {
      expect(compare(valid, candidate)).toEqual({
        validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('is inconclusive when discriminator propertyName changes', () => {
    const schemas = { A: { type: 'object' } };
    const before = doc(
      {
        '/items': {
          post: operation(discriminatorSchema('kind', { a: '#/components/schemas/A' }, ['A'])),
        },
      },
      schemas,
    );
    const after = doc(
      {
        '/items': {
          post: operation(discriminatorSchema('type', { a: '#/components/schemas/A' }, ['A'])),
        },
      },
      schemas,
    );

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('is inconclusive for remote, relative, non-component, and composed references without fetching', () => {
    const schemas = { A: { type: 'object' } };
    const valid = doc(
      {
        '/items': {
          post: operation(discriminatorSchema('kind', { a: '#/components/schemas/A' }, ['A'])),
        },
      },
      schemas,
    );
    const unsupportedRefs = [
      'https://example.com/schemas/A.json',
      './other.yaml#/components/schemas/A',
      '#/definitions/A',
      '#/components/parameters/A',
      '#/$defs/A',
      '#/components/schemas/A~1B',
    ];
    for (const badRef of unsupportedRefs) {
      expect(
        compare(
          valid,
          doc(
            {
              '/items': {
                post: operation({
                  oneOf: [{ $ref: badRef }],
                  discriminator: { propertyName: 'kind', mapping: { a: badRef } },
                }),
              },
            },
            schemas,
          ),
        ),
      ).toEqual({
        validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }

    for (const badSchema of [
      { $ref: '#/components/schemas/A' },
      { allOf: [ref('A')] },
      { anyOf: [ref('A')] },
      { oneOf: [ref('A')] },
      {
        oneOf: [{ type: 'object', properties: { kind: { type: 'string' } } }],
        discriminator: { propertyName: 'kind', mapping: { a: '#/components/schemas/A' } },
      },
    ]) {
      expect(compare(valid, doc({ '/items': { post: operation(badSchema) } }, schemas))).toEqual({
        validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('is inconclusive for OpenAPI 3.0 and malformed document or operation shapes', () => {
    const valid = doc(
      {
        '/items': {
          post: operation(discriminatorSchema('kind', { a: '#/components/schemas/A' }, ['A'])),
        },
      },
      { A: { type: 'object' } },
    );
    const invalidDocs = [
      { openapi: '3.0.3', paths: {} },
      { openapi: '3.1.0', paths: {}, extra: true },
      { openapi: '3.1.0', paths: { '/bad path': {} } },
      { openapi: '3.1.0', paths: { '/ok': { post: { tags: ['dup', 'dup'] } } } },
      { openapi: '3.1.0', paths: { '/ok': { post: { tags: [123] } } } },
      { openapi: '3.1.0', paths: { '/ok': { post: { operationId: 42 } } } },
      doc(
        {
          '/items': {
            post: operation({
              oneOf: [ref('A'), ref('A')],
              discriminator: { propertyName: 'kind', mapping: { a: '#/components/schemas/A' } },
            }),
          },
        },
        { A: { type: 'object' } },
      ),
      doc(
        {
          '/items': {
            post: operation(discriminatorSchema('', { a: '#/components/schemas/A' }, ['A'])),
          },
        },
        { A: { type: 'object' } },
      ),
    ];

    for (const bad of invalidDocs) {
      expect(compare(valid, bad)).toEqual({
        validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds traversal, rejects non-JSON graphs and cycles, and does not mutate input', () => {
    const schemas = { A: { type: 'object' }, B: { type: 'object' } };
    const before = doc(
      {
        '/a': {
          post: operation(
            discriminatorSchema('kind', { a: '#/components/schemas/A' }, ['A', 'B']),
            { tags: ['t1'] },
          ),
        },
      },
      schemas,
    );
    const after = doc(
      {
        '/a': {
          post: operation(
            discriminatorSchema('kind', { a: '#/components/schemas/B' }, ['A', 'B']),
            { tags: ['t1'] },
          ),
        },
      },
      schemas,
    );
    const beforeSnap = structuredClone(before);
    const afterSnap = structuredClone(after);
    expect(compare(before, after)).toEqual(compare(before, after));
    expect(before).toEqual(beforeSnap);
    expect(after).toEqual(afterSnap);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
    expect(() => compare({ openapi: '3.1.0', paths: {}, n: Number.NaN }, doc({}))).toThrow(
      'invalid or oversized input',
    );
    expect(() => compare({ openapi: '3.1.0', paths: {}, s: 'x'.repeat(513) }, doc({}))).toThrow(
      'invalid or oversized input',
    );
  });

  it('bounds diagnostic output by returning inconclusive when changes exceed the cap', () => {
    const schemas: Record<string, unknown> = { A: { type: 'object' }, B: { type: 'object' } };
    const beforeMapping: Record<string, string> = {};
    const afterMapping: Record<string, string> = {};
    for (let i = 0; i < 600; i += 1) {
      beforeMapping[`k${i}`] = '#/components/schemas/A';
      afterMapping[`k${i}`] = '#/components/schemas/B';
    }
    const before = doc(
      {
        '/p1': { post: operation(discriminatorSchema('kind', beforeMapping, ['A', 'B'])) },
        '/p2': { post: operation(discriminatorSchema('kind', beforeMapping, ['A', 'B'])) },
      },
      schemas,
    );
    const after = doc(
      {
        '/p1': { post: operation(discriminatorSchema('kind', afterMapping, ['A', 'B'])) },
        '/p2': { post: operation(discriminatorSchema('kind', afterMapping, ['A', 'B'])) },
      },
      schemas,
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
