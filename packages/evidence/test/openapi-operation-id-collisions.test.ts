import { describe, expect, it } from 'vitest';
import { compareOpenApiOperationIdCollisions as compare } from '../src/openapi-operation-id-collisions.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const read = { operationId: 'read' };
const a = { path: '/a', method: 'get' };
const b = { path: '/b', method: 'post' };
const pair = { '/a': { get: read }, '/b': { post: read } };
const clean = { validatorVersion: '1.0.0', status: 'complete', diagnostics: [] };
const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI operationId collisions', () => {
  it('distinguishes moving a unique ID from retaining its owner and naming another operation', () => {
    const before = doc({ '/a': { get: read }, '/b': { post: {} } });
    expect(compare(before, doc({ '/b': { post: read } }))).toEqual(clean);
    expect(
      compare(before, doc({ '/a': { get: { operationId: 'list' } }, '/b': { post: read } })),
    ).toEqual(clean);
    expect(compare(before, doc(pair))).toEqual({
      ...clean,
      diagnostics: [
        {
          code: 'new-operation-id-collision',
          operationId: 'read',
          operations: [a, b],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('groups new IDs across paths and methods in stable ID, path and method order', () => {
    const other = { operationId: 'Read' };
    const before = doc({ '/a': { get: {}, post: {} } });
    const after = {
      openapi: '3.1.0',
      paths: {
        '/b': { post: read, get: other },
        '/a': { delete: read, post: read, put: other, get: read },
      },
    };
    const snapshot = structuredClone([before, after]);
    const result = compare(before, after);
    expect(result).toEqual({
      ...clean,
      diagnostics: [
        {
          code: 'new-operation-id-collision',
          operationId: 'Read',
          operations: [
            { path: '/a', method: 'put' },
            { path: '/b', method: 'get' },
          ],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'new-operation-id-collision',
          operationId: 'read',
          operations: [a, { path: '/a', method: 'post' }, { path: '/a', method: 'delete' }, b],
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(
      compare(before, {
        ...after,
        paths: {
          '/a': { get: read, put: other, post: read, delete: read },
          '/b': { get: other, post: read },
        },
      }),
    ).toEqual(result);
    expect([before, after]).toEqual(snapshot);
  });

  it('detects cross-method reuse even if no path is added', () => {
    const before = doc({ '/a': { get: read, post: { operationId: 'create' } } });
    const after = doc({ '/a': { post: read, get: read } });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'new-operation-id-collision',
        operationId: 'read',
        operations: [a, { path: '/a', method: 'post' }],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports only the additional members separately from all current witnesses', () => {
    const additions = [
      { path: '/a', method: 'patch' },
      { path: '/c', method: 'trace' },
    ];
    const after = doc({
      '/c': { trace: read },
      '/b': { post: read },
      '/a': { patch: read, get: read },
    });
    expect(compare(doc(pair), after).diagnostics).toEqual([
      {
        code: 'operation-id-collision-members-added',
        operationId: 'read',
        operations: [a, additions[0], b, additions[1]],
        addedOperations: additions,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares membership even if a different method leaves the group at the same time', () => {
    const replacement = { path: '/a', method: 'head' };
    expect(
      compare(doc(pair), doc({ '/a': { head: read }, '/b': { post: read } })).diagnostics,
    ).toEqual([
      {
        code: 'operation-id-collision-members-added',
        operationId: 'read',
        operations: [replacement, b],
        addedOperations: [replacement],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('suppresses reordered, shrinking and resolved groups', () => {
    const before = doc({ ...pair, '/c': { options: read } });
    expect(compare(before, doc({ '/c': { options: read }, ...pair }))).toEqual(clean);
    expect(compare(before, doc(pair))).toEqual(clean);
    expect(compare(before, doc({ '/a': { get: read } }))).toEqual(clean);
    expect(compare(before, doc({}))).toEqual(clean);
  });

  it('ignores unnamed operations and compares strings without case folding or trimming', () => {
    expect(
      compare(
        doc({}),
        doc({
          '/a': {
            get: read,
            put: { operationId: 'Read' },
            post: { operationId: 'read ' },
            options: {},
          },
          '/A': { get: {}, head: {} },
        }),
      ),
    ).toEqual(clean);
  });

  it.each(['', '__proto__', 'x'.repeat(128)])('indexes explicit string %j', (operationId) => {
    const op = { operationId };
    expect(compare(doc({}), doc({ '/a': { get: op }, '/b': { post: op } })).diagnostics).toEqual([
      {
        code: 'new-operation-id-collision',
        operationId,
        operations: [a, b],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores bounded extensions and nested metadata even when they look like operations', () => {
    const after = {
      ...doc({
        'x-path': { get: read },
        '/a': {
          'x-operation': read,
          parameters: [{ in: 'query', name: 'q', schema: read }],
          get: { ...read, 'x-data': read, responses: { '200': read } },
        },
        '/b': { post: read },
      }),
      'x-extra': { paths: pair },
      info: { evidenceLevel: 'runtime_verified' },
    };
    expect(compare(doc({}), after)).toEqual(compare(doc({}), doc(pair)));
  });

  it('withholds all conclusions if either document has unresolved or unsupported data', () => {
    for (const invalid of [
      { openapi: '3.1.0' },
      { openapi: '3.2.0', paths: {} },
      { ...doc({}), webhooks: { event: { get: read } } },
      doc({ ...pair, '/c': { $ref: '#/paths/~1a', get: read } }),
      doc({ '/c': { get: { $ref: 'other.json' } } }),
      doc({ '/c': { get: { callbacks: {} } } }),
      doc({ '/c': { parameters: [{ $ref: '#/components/parameters/id' }] } }),
      doc({ 'no-slash': {} }),
      doc({ '/a': { GET: read } }),
      doc({ '/a': null }),
      doc({ '/a': { get: [] } }),
      ...[null, false, 5, 'x'.repeat(129)].map((operationId) =>
        doc({ '/a': { get: { operationId } } }),
      ),
    ]) {
      expect(compare(doc({}), invalid)).toEqual(inconclusive);
      expect(compare(invalid, doc(pair))).toEqual(inconclusive);
    }
  });

  it('rejects accessor properties without executing them', () => {
    let called = false;
    const op = {
      get operationId() {
        called = true;
        return 'read';
      },
    };
    expect(() => compare(doc({}), doc({ '/a': { get: op } }))).toThrow(
      'invalid or oversized input',
    );
    expect(called).toBe(false);
  });

  it('accepts the document limits and rejects the next path', () => {
    const paths = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`/p${i}`, {}]));
    const full = {
      ...doc(paths),
      'x-data': { ['k'.repeat(512)]: Array(1000).fill('v'.repeat(512)) },
    };
    expect(compare(full, full)).toEqual(clean);
    expect(() => compare(full, doc({ ...paths, '/extra': {} }))).toThrow(
      'invalid or oversized input',
    );
  });

  it('bounds both graphs including unsupported and ignored fields before drawing conclusions', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    const wide = Array.from({ length: 1000 }, () => null);
    let deep: unknown = null;
    for (let i = 0; i < 13; i++) deep = [deep];
    for (const data of [
      cycle,
      deep,
      Array(2),
      [...wide, null],
      Array(20).fill(wide),
      'x'.repeat(513),
      { ['x'.repeat(513)]: 1 },
      Infinity,
      undefined,
      new Date(),
    ]) {
      const bad = { ...doc(pair), 'x-data': data };
      expect(() => compare(bad, doc({}))).toThrow(/^invalid or oversized input$/);
      expect(() => compare(null, bad)).toThrow(/^invalid or oversized input$/);
    }
  });
});
