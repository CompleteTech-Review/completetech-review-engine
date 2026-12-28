import { describe, expect, it } from 'vitest';
import { diffPublicExports } from '../src/public-export-delta.js';

const entry = (
  exports: { name: string; namespace: 'type' | 'value'; declaration?: string }[],
  extra = {},
) => ({
  packageName: 'example',
  entryPoint: '.',
  exports,
  unresolvedStar: false,
  ...extra,
});
const symbol = (name: string, namespace: 'type' | 'value') => ({ name, namespace });
const diff = (before: unknown[], after: unknown[]) => diffPublicExports({ before, after } as never);

describe('public export delta', () => {
  it('compares public aliases, not internal declarations, and separates additions', () => {
    const before = [entry([{ ...symbol('publicAlias', 'value'), declaration: 'old/internal' }])];
    const after = [
      entry([
        { ...symbol('publicAlias', 'value'), declaration: 'new/internal' },
        symbol('newName', 'type'),
      ]),
    ];
    const copy = structuredClone({ before, after });
    const result = diff(before, after);
    expect(result.diagnostics).toEqual([]);
    expect(result.additions).toEqual([
      { packageName: 'example', entryPoint: '.', name: 'newName', namespace: 'type' },
    ]);
    expect({ before, after }).toEqual(copy);
    expect(JSON.stringify(result)).not.toContain('internal');
  });
  it('detects removed default and value replaced by type only without conflating entry points', () => {
    const before = [
      entry([symbol('default', 'value'), symbol('Widget', 'value')]),
      entry([symbol('Widget', 'value')], { entryPoint: './other' }),
    ];
    const after = [
      entry([symbol('Widget', 'type')]),
      entry([symbol('Widget', 'value')], { entryPoint: './other' }),
    ];
    const result = diff(before, after);
    expect(result.diagnostics).toEqual([
      {
        code: 'lost-value',
        packageName: 'example',
        entryPoint: '.',
        name: 'Widget',
        namespace: 'value',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-export',
        packageName: 'example',
        entryPoint: '.',
        name: 'default',
        namespace: 'value',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([
      { packageName: 'example', entryPoint: '.', name: 'Widget', namespace: 'type' },
    ]);
  });
  it('reports unresolved stars and suppresses changes that depend on missing information', () => {
    const before = [
      entry([symbol('old', 'value'), symbol('same', 'value')], { unresolvedStar: true }),
    ];
    const after = [
      entry([symbol('new', 'value'), symbol('same', 'value')], { unresolvedStar: true }),
    ];
    const result = diff(before, after);
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-star',
        packageName: 'example',
        entryPoint: '.',
        side: 'after',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unresolved-star',
        packageName: 'example',
        entryPoint: '.',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([]);
  });
  it('only suppresses changes dependent on the unresolved side', () => {
    const old = entry([symbol('old', 'value')], { unresolvedStar: true });
    const current = entry([symbol('new', 'value')]);
    const result = diff([old], [current]);
    expect(result.diagnostics.map((d) => d.code)).toEqual(['unresolved-star', 'removed-export']);
    expect(result.additions).toEqual([]);
    const reverse = diff([current], [old]);
    expect(reverse.diagnostics.map((d) => d.code)).toEqual(['unresolved-star']);
    expect(reverse.additions.map((item) => item.name)).toEqual(['old']);
  });
  it('compares default in both namespaces despite unresolved stars', () => {
    const defaults = entry([symbol('default', 'type'), symbol('default', 'value')]);
    const star = entry([], { unresolvedStar: true });
    const removed = diff([defaults], [star]);
    expect(removed.diagnostics.map((d) => [d.code, 'namespace' in d && d.namespace])).toEqual([
      ['unresolved-star', false],
      ['removed-export', 'type'],
      ['removed-export', 'value'],
    ]);
    const added = diff([star], [defaults]);
    expect(added.diagnostics.map((d) => d.code)).toEqual(['unresolved-star']);
    expect(added.additions.map((item) => [item.name, item.namespace])).toEqual([
      ['default', 'type'],
      ['default', 'value'],
    ]);
    const typeOnly = entry([symbol('default', 'type')], { unresolvedStar: true });
    expect(diff([defaults], [typeOnly]).diagnostics.map((d) => d.code)).toEqual([
      'unresolved-star',
      'lost-value',
    ]);
  });
  it('reports removals in each namespace and handles absent entry points', () => {
    expect(
      diff([entry([symbol('Thing', 'type'), symbol('Thing', 'value')])], []).diagnostics.map(
        (d) => [d.code, 'namespace' in d && d.namespace],
      ),
    ).toEqual([
      ['removed-export', 'type'],
      ['removed-export', 'value'],
    ]);
    expect(diff([], [entry([symbol('Thing', 'value')])]).additions).toHaveLength(1);
  });
  it('is stable across input ordering and ignores untrusted extra report fields', () => {
    const a = entry([symbol('z', 'value'), symbol('a', 'type')], {
      source: 'private message',
      evidenceLevel: 'runtime_verified',
    });
    const b = entry([symbol('a', 'type'), symbol('z', 'value')]);
    expect(diff([a], [])).toEqual(diff([b], []));
    expect(JSON.stringify(diff([a], []))).not.toContain('private message');
    expect(JSON.stringify(diff([a], []))).not.toContain('runtime_verified');
  });
  it('rejects malformed, duplicate, sparse and oversized inputs without echoing them', () => {
    const invalid = [
      null,
      {},
      entry([symbol('x', 'value'), symbol('x', 'value')]),
      entry([], { unresolvedStar: 'yes' }),
      entry([symbol('bad name', 'type')]),
      entry(new Array(1)),
      entry([], { entryPoint: '../secret' }),
    ];
    for (const item of invalid) expect(() => diff([item], [])).toThrow('invalid normalized input');
    expect(() => diff([entry([]), entry([])], [])).toThrow('invalid normalized input');
    expect(() => diff(new Array(1), [])).toThrow('invalid normalized input');
    expect(() => diff(Array(1001).fill(entry([])), [])).toThrow('invalid normalized input');
    expect(() => diff([entry(Array(10001).fill(symbol('x', 'value')))], [])).toThrow(
      'invalid normalized input',
    );
  });
});
