import { describe, expect, it, vi } from 'vitest';
import { compareOpenApiCallbackOperationLoss as compare } from '../src/openapi-callback-operation-loss.js';

const primary = '{$request.body#/callbackUrl}';
const backup = '{$request.body#/backupUrl}';
const location = (line: number, path = 'api/callbacks.yaml') => ({ path, line, column: 5 });
const nested = (line: number) => ({ location: location(line) });
const parent = (callbacks: unknown, line = 8) => ({
  location: location(line, 'api/paths.yaml'),
  callbacks,
});
const inventory = (paths: unknown) => ({ openapi: '3.1.0', complete: true, resolved: true, paths });
const subscriptions = (callbacks: unknown) =>
  inventory({ '/subscriptions': { post: parent(callbacks) } });
const before = subscriptions({ notify: { [primary]: { post: nested(20) } } });
const empty = subscriptions({});
const loss = {
  code: 'removed-callback-operation',
  path: '/subscriptions',
  method: 'post',
  callback: 'notify',
  expression: primary,
  callbackMethod: 'post',
  beforeLocation: location(20),
  afterParentLocation: location(8, 'api/paths.yaml'),
  evidenceLevel: 'static_tool',
};
const complete = (...diagnostics: unknown[]) => ({
  validatorVersion: '1.0.0',
  status: 'complete',
  diagnostics,
});
const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI callback operation loss', () => {
  it('reports the missing method with its old location and the retained parent’s new location', () => {
    const old = subscriptions({ notify: { [primary]: { post: nested(20), put: nested(24) } } });
    const current = inventory({
      '/subscriptions': { post: parent({ notify: { [primary]: { put: nested(40) } } }, 12) },
    });
    expect(compare(old, current)).toEqual(
      complete({
        ...loss,
        afterParentLocation: location(12, 'api/paths.yaml'),
      }),
    );
  });

  it('distinguishes expressions with the same method and callbacks with the same expression', () => {
    const retained = { [backup]: { post: nested(30) } };
    const other = { [primary]: { post: nested(50) } };
    const old = subscriptions({ other, notify: { ...retained, [primary]: { post: nested(20) } } });
    expect(compare(old, subscriptions({ notify: retained, other }))).toEqual(complete(loss));
  });

  it('reports each operation when the whole named callback disappears', () => {
    const old = subscriptions({
      notify: {
        [primary]: { post: nested(20), delete: nested(22) },
        [backup]: { put: nested(30) },
      },
    });
    expect(compare(old, empty)).toEqual(
      complete(
        { ...loss, expression: backup, callbackMethod: 'put', beforeLocation: location(30) },
        loss,
        { ...loss, callbackMethod: 'delete', beforeLocation: location(22) },
      ),
    );
  });

  it('compares literal expressions without interpreting URL templates or invoking fetch', () => {
    const expression = 'https://example.invalid/{$request.body#/a~1b}?id={$request.query.id}';
    const make = (key: string) => subscriptions({ notify: { [key]: { post: nested(20) } } });
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
    try {
      expect(compare(make(expression), make(expression.replace('~1', '/')))).toEqual(
        complete({ ...loss, expression }),
      );
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('treats a case-only callback rename as loss of the original name', () => {
    expect(compare(before, subscriptions({ Notify: { [primary]: { post: nested(20) } } }))).toEqual(
      complete(loss),
    );
  });

  it('ignores removed parents, including path and method changes', () => {
    for (const paths of [
      {},
      { '/Subscriptions': { post: parent({}) } },
      { '/subscriptions': { put: parent({}) } },
    ])
      expect(compare(before, inventory(paths))).toEqual(complete());
  });

  it('keeps identical callbacks on other methods and paths separate', () => {
    const shared = parent({ notify: { [primary]: { post: nested(20) } } });
    const paths = (post: unknown) => ({
      '/subscriptions': { get: shared, post },
      '/other': { post: shared },
    });
    const old = { ...inventory(paths(shared)), openapi: '3.0.3' };
    expect(compare(old, inventory(paths(parent({}))))).toEqual(complete(loss));
  });

  it('ignores additions and location changes on retained operations', () => {
    const current = subscriptions({
      notify: { [primary]: { post: nested(80), trace: nested(90) } },
    });
    expect(compare(before, current)).toEqual(complete());
    expect(compare(empty, current)).toEqual(complete());
  });

  it('orders losses by identity across reordered maps without mutating either input', () => {
    const make = (reverse: boolean, keep: boolean) => {
      const map = (entries: [string, unknown][]) =>
        Object.fromEntries(reverse ? entries.reverse() : entries);
      const methods = keep
        ? { put: nested(11) }
        : map([
            ['post', nested(20)],
            ['put', nested(11)],
            ['get', nested(19)],
          ]);
      const expressions = map([
        [primary, methods],
        [backup, methods],
      ]);
      const op = parent(
        map([
          ['notify', expressions],
          ['audit', expressions],
        ]),
      );
      return inventory(
        map([
          ['/z', { post: op }],
          [
            '/a',
            map([
              ['post', op],
              ['get', op],
            ]),
          ],
        ]),
      );
    };
    const old = make(false, false);
    const current = make(false, true);
    const snapshot = structuredClone([old, current]);
    const result = compare(old, current);
    expect(result.diagnostics).toHaveLength(24);
    expect(result.diagnostics[0]).toEqual({
      ...loss,
      path: '/a',
      method: 'get',
      callback: 'audit',
      expression: backup,
      callbackMethod: 'get',
      beforeLocation: location(19),
    });
    expect(compare(make(true, false), make(true, true))).toEqual(result);
    expect(compare(old, make(true, false))).toEqual(complete());
    expect([old, current]).toEqual(snapshot);
  });

  it('suppresses all losses when either inventory is incomplete or lacks resolution assurance', () => {
    for (const side of [before, empty]) {
      for (const invalid of [
        { ...side, complete: false },
        { ...side, resolved: false },
        { ...side, complete: 'true' },
        { ...side, resolved: 1 },
        { openapi: side.openapi, paths: side.paths, complete: true },
        { openapi: side.openapi, paths: side.paths, resolved: true },
      ]) {
        expect(compare(invalid, empty)).toEqual(inconclusive);
        expect(compare(before, invalid)).toEqual(inconclusive);
      }
    }
  });

  it('refuses unresolved references even alongside an apparent loss on a different parent', () => {
    const ref = { $ref: '#/components/callbacks/Notify' };
    for (const other of [
      ref,
      { get: ref },
      { get: parent({ other: ref }) },
      { get: parent({ other: { [primary]: { $ref: 'https://example.invalid/item' } } }) },
      { get: parent({ other: { [primary]: { post: ref } } }) },
    ]) {
      const invalid = inventory({ '/subscriptions': { post: parent({}) }, '/other': other });
      expect(compare(before, invalid)).toEqual(inconclusive);
      expect(compare(invalid, empty)).toEqual(inconclusive);
    }
  });

  it('rejects unsupported shapes, invalid identifiers and missing or unsafe source locations', () => {
    const operation = (post: unknown) => inventory({ '/subscriptions': { post } });
    for (const invalid of [
      null,
      { ...empty, openapi: '2.0' },
      inventory([]),
      inventory({ bad: {} }),
      inventory({ '/subscriptions': { POST: parent({}) } }),
      operation({ location: location(1) }),
      operation({ callbacks: {} }),
      operation({ ...parent({}), complete: false }),
      subscriptions(null),
      subscriptions({ '': {} }),
      subscriptions({ notify: [] }),
      subscriptions({ notify: { ' ': {} } }),
      subscriptions({ notify: { [primary]: null } }),
      subscriptions({ notify: { [primary]: { POST: nested(2) } } }),
      subscriptions({ notify: { [primary]: { post: {} } } }),
    ])
      expect(compare(before, invalid)).toEqual(inconclusive);
    for (const bad of [
      location(0),
      location(1.1),
      location(2, '../paths.yaml'),
      location(2, '/paths.yaml'),
      { ...location(2), column: 0 },
      { ...location(2), column: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect(compare(before, operation({ ...parent({}), location: bad }))).toEqual(inconclusive);
      expect(
        compare(subscriptions({ notify: { [primary]: { post: { location: bad } } } }), empty),
      ).toEqual(inconclusive);
    }
  });

  it('bounds both graphs including unsupported data and rejects non-JSON input without invoking getters', () => {
    const expression = 'x'.repeat(512);
    const max = subscriptions({ notify: { [expression]: { post: nested(20) } } });
    expect(compare(max, empty)).toEqual(complete({ ...loss, expression }));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const getter = vi.fn();
    const accessor = Object.defineProperty({}, 'item', { enumerable: true, get: getter });
    const deep = (n: number): unknown => (n === 0 ? null : { child: deep(n - 1) });
    for (const extra of [
      cyclic,
      accessor,
      new Date(),
      NaN,
      undefined,
      () => null,
      new Array(1),
      'x'.repeat(513),
      { ['x'.repeat(513)]: {} },
      Array(1001).fill(null),
      deep(12),
      Array(20).fill(Array(1000).fill(null)),
    ]) {
      expect(() => compare({ ...before, extra }, empty)).toThrow('invalid or oversized input');
      expect(() => compare(before, { ...empty, extra })).toThrow('invalid or oversized input');
    }
    expect(getter).not.toHaveBeenCalled();
  });
});
