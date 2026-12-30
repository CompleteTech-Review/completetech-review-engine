import { describe, expect, it } from 'vitest';
import { compareOpenApiOperationIds } from '../src/openapi-operation-id-delta.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const compare = (before: unknown, after: unknown) => compareOpenApiOperationIds(before, after);

describe('offline OpenAPI operationId delta', () => {
  it('reports removed and changed explicit IDs on retained exact path and method pairs', () => {
    expect(
      compare(
        doc({ '/a': { get: { operationId: 'old' }, post: { operationId: 'gone' } } }),
        doc({ '/a': { get: { operationId: 'new' }, post: {} } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'changed-operation-id',
        path: '/a',
        method: 'get',
        previousOperationId: 'old',
        operationId: 'new',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-operation-id',
        path: '/a',
        method: 'post',
        operationId: 'gone',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('matches swaps by exact coordinates and treats case changes as changed IDs', () => {
    expect(
      compare(
        doc({ '/a': { get: { operationId: 'one' }, post: { operationId: 'two' } } }),
        doc({ '/a': { get: { operationId: 'two' }, post: { operationId: 'ONE' } } }),
      )
        .diagnostics.filter((item) => item.code !== 'inconclusive')
        .map((item) => [item.code, item.path, item.method]),
    ).toEqual([
      ['changed-operation-id', '/a', 'get'],
      ['changed-operation-id', '/a', 'post'],
    ]);
  });

  it('does not report newly named operations or removed HTTP operations', () => {
    expect(
      compare(
        doc({ '/a': { get: {}, post: { operationId: 'removed' } } }),
        doc({ '/a': { get: { operationId: 'added' } } }),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports each coordinate for newly duplicated IDs, but not preexisting duplicates', () => {
    const before = doc({
      '/a': { get: { operationId: 'existing' } },
      '/b': { get: { operationId: 'dup' }, post: { operationId: 'dup' } },
    });
    const after = doc({
      '/a': { get: { operationId: 'dup' } },
      '/b': { get: { operationId: 'dup' }, post: { operationId: 'dup' } },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'changed-operation-id',
        path: '/a',
        method: 'get',
        previousOperationId: 'existing',
        operationId: 'dup',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      compare(
        doc({ '/a': { get: { operationId: 'one' } }, '/b': { post: { operationId: 'two' } } }),
        doc({ '/a': { get: { operationId: 'same' } }, '/b': { post: { operationId: 'same' } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'changed-operation-id',
        path: '/a',
        method: 'get',
        previousOperationId: 'one',
        operationId: 'same',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'duplicate-operation-id',
        path: '/a',
        method: 'get',
        operationId: 'same',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-operation-id',
        path: '/b',
        method: 'post',
        previousOperationId: 'two',
        operationId: 'same',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'duplicate-operation-id',
        path: '/b',
        method: 'post',
        operationId: 'same',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps methods on a shared path independent', () => {
    expect(
      compare(
        doc({ '/same': { get: { operationId: 'read' }, post: { operationId: 'write' } } }),
        doc({ '/same': { get: { operationId: 'read' }, post: { operationId: 'write2' } } }),
      ).diagnostics,
    ).toEqual([
      {
        code: 'changed-operation-id',
        path: '/same',
        method: 'post',
        previousOperationId: 'write',
        operationId: 'write2',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('withholds conclusions for incomplete or unsupported references', () => {
    for (const other of [
      { openapi: '3.0.3' },
      doc({ '/a': { $ref: '#/paths/elsewhere' } }),
      doc({ '/a': { get: { operationId: 'new', callbacks: { cb: {} } } } }),
      doc({ '/a': { get: { operationId: 4 } } }),
    ]) {
      expect(compare(doc({ '/a': { get: { operationId: 'old' } } }), other)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('bounds inputs, is deterministic, and does not mutate them', () => {
    const before = doc({ '/z': { post: { operationId: 'old' }, get: {} }, '/a': { get: {} } });
    const snapshot = structuredClone(before);
    const after = doc({ '/z': { get: {}, post: {} }, '/a': { get: {} } });
    expect(compare(before, after)).toEqual(
      compare(doc({ '/a': { get: {} }, '/z': { get: {}, post: { operationId: 'old' } } }), after),
    );
    expect(before).toEqual(snapshot);
    expect(() =>
      compare(
        doc(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`/p${i}`, {}]))),
        doc({}),
      ),
    ).toThrow('invalid or oversized input');
  });
});
