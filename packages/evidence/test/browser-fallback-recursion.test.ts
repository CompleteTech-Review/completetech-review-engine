import { describe, expect, it } from 'vitest';
import {
  BROWSER_FALLBACK_RECURSION_VERSION,
  checkBrowserFallbackRecursion,
  type BrowserFallbackRecursionInput,
} from '../src/browser-fallback-recursion.js';
import { BROWSER_SUPPORT_CHECK_VERSION, type SupportEntry } from '../src/browser-support-check.js';

const source = { repository: 'repo', revision: 'head', path: 'src/app.css', line: 4 };
const target = { browser: 'alpha', version: '1' };
const other = { ...target, version: '1.0' };
const usage = (feature: string) => ({ feature, source });
const edge = (from: string, to: string) => ({ from, to, source });
const row = (feature: string, support: SupportEntry['support'] = 'unsupported'): SupportEntry => ({
  ...target,
  feature,
  support,
});
const table = (...entries: SupportEntry[]) => ({ revision: 'data-1', entries });
const base = {
  usages: [usage('a')],
  targets: [target],
  table: table(row('a'), row('b')),
  expectedTableRevision: 'data-1',
  edges: [edge('a', 'b'), edge('b', 'a')],
};
const run = (changes: Partial<BrowserFallbackRecursionInput> = {}) =>
  checkBrowserFallbackRecursion({ ...base, ...changes });

describe('offline browser fallback recursion', () => {
  it('reports a self-reference with the requested source and pinned static provenance', () => {
    const result = run({ edges: [edge('a', 'a')] });
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_FALLBACK_RECURSION_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: 'data-1',
      tableRevisionMatches: true,
      evidenceLevel: 'static_tool',
    });
    expect(result.results).toMatchObject([
      {
        primary: { feature: 'a', source, target, status: 'unsupported' },
        status: 'cycle',
        cycleWitness: ['a', 'a'],
      },
    ]);
  });

  it('returns the same closed witness from either member and excludes the entry path', () => {
    const input = {
      usages: [usage('start'), usage('b'), usage('a')],
      edges: [edge('start', 'b'), ...base.edges],
      table: table(row('start'), row('b'), row('a')),
    };
    const before = structuredClone(input);
    const result = run(input);
    expect(result.results.map(({ primary, ...outcome }) => [primary.feature, outcome])).toEqual(
      ['start', 'b', 'a'].map((id) => [id, { status: 'cycle', cycleWitness: ['a', 'b', 'a'] }]),
    );
    expect(run({ ...input, table: table(...input.table.entries.toReversed()) })).toEqual(result);
    expect(input).toEqual(before);
  });

  it('finds a later supported exit through another branch even after revisiting an ancestor', () => {
    const result = run({
      usages: [usage('a'), usage('b')],
      edges: [...base.edges, edge('a', 'c'), edge('c', 'ok')],
      table: table(row('a'), row('b'), row('c'), row('ok', 'supported')),
    });
    expect(result.results).toHaveLength(2);
    for (const item of result.results) {
      expect(item).toMatchObject({ status: 'supported', supportedFeature: 'ok' });
      expect(item).not.toHaveProperty('cycleWitness');
    }
  });

  it('suppresses a trapped branch when the request has another supported alternative', () => {
    const result = run({
      usages: [usage('start'), usage('a')],
      edges: [edge('start', 'a'), edge('start', 'ok'), ...base.edges],
      table: table(row('start'), row('a'), row('b'), row('ok', 'supported')),
    });
    expect(result.results).toMatchObject([
      { status: 'supported', supportedFeature: 'ok' },
      { status: 'cycle', cycleWitness: ['a', 'b', 'a'] },
    ]);
    expect(result.results[0]).not.toHaveProperty('cycleWitness');
  });

  it('stops at a supported primary on just one exact target and coalesces repeated targets', () => {
    const result = run({
      targets: [other, target, other],
      table: table(...base.table.entries, { ...row('a', 'supported'), ...other }),
    });
    expect(result.results).toMatchObject([
      { primary: { target: other }, status: 'supported', supportedFeature: 'a' },
      { primary: { target }, status: 'cycle', cycleWitness: ['a', 'b', 'a'] },
    ]);
    expect(result.results[0]).not.toHaveProperty('cycleWitness');
  });

  it('ignores disconnected cycles and distinguishes acyclic exhaustion from recursion', () => {
    const input = {
      usages: [usage('start')],
      edges: [edge('start', 'end'), ...base.edges],
      table: table(row('start'), row('end'), row('a'), row('b')),
    };
    expect(run(input).results).toEqual([
      { primary: expect.objectContaining({ feature: 'start' }), status: 'unsupported' },
    ]);
    expect(run({ usages: [] }).results).toEqual([]);
  });

  it('uses real ordered edges for the witness and trims the non-repeating prefix', () => {
    const result = run({
      edges: [edge('a', 'c'), edge('c', 'b'), edge('b', 'c'), edge('b', 'a')],
      table: table(row('a'), row('b'), row('c')),
    });
    expect(result.results[0]).toMatchObject({ status: 'cycle', cycleWitness: ['c', 'b', 'c'] });
  });

  it('distinguishes an unsupported dead end from a closed component', () => {
    const item = run({
      edges: [...base.edges, edge('b', 'end')],
      table: table(...base.table.entries, row('end')),
    }).results[0];
    expect(item?.status).toBe('unsupported');
    expect(item).not.toHaveProperty('cycleWitness');
  });

  it('prefers a supported alternative over uncertainty, and uncertainty over a trapped branch', () => {
    const input = {
      edges: [edge('start', 'a'), edge('start', 'unknown'), ...base.edges],
      usages: [usage('start')],
      table: table(...base.table.entries, row('start'), row('ok', 'supported')),
    };
    const uncertain = run(input).results[0];
    expect(uncertain).toMatchObject({ status: 'unresolved', unresolvedFeature: 'unknown' });
    expect(uncertain).not.toHaveProperty('cycleWitness');
    const supported = run({ ...input, edges: [...input.edges, edge('start', 'ok')] });
    expect(supported.results[0]).toMatchObject({ status: 'supported', supportedFeature: 'ok' });
  });

  it('chooses a reachable sink cycle in declaration order even behind a non-closed cycle', () => {
    const left = edge('a', 'left');
    const right = edge('a', 'right');
    const choose = (first: typeof left, second: typeof left) =>
      run({
        edges: [...base.edges, first, second, edge('left', 'left'), edge('right', 'right')],
        table: table(row('a'), row('b'), row('left'), row('right')),
      }).results[0];
    expect(choose(right, left)).toMatchObject({
      status: 'cycle',
      cycleWitness: ['right', 'right'],
    });
    expect(choose(left, right)).toMatchObject({ status: 'cycle', cycleWitness: ['left', 'left'] });
  });

  it.each([
    [[], 'missing-entry'],
    [[row('exit', 'partial')], 'table-partial'],
    [[row('exit', 'unknown')], 'table-unknown'],
    [[{ ...row('exit', 'supported'), flags: ['prefix'] }], 'support-flags'],
    [[row('exit'), row('exit', 'supported')], 'conflicting-entries'],
  ] as const)('keeps uncertain exits unresolved for %j', (entries, reason) => {
    const item = run({
      edges: [...base.edges, edge('b', 'exit')],
      table: table(...base.table.entries, ...entries),
    }).results[0];
    expect(item).toMatchObject({ status: 'unresolved', unresolvedFeature: 'exit', reason });
    expect(item).not.toHaveProperty('cycleWitness');
  });

  it('requires known unsupported members, targets and a matching revision', () => {
    for (const [changes, reason] of [
      [{ table: table(row('a')) }, 'missing-entry'],
      [{ targets: [] }, 'missing-targets'],
      [{ table: { entries: base.table.entries } }, 'missing-table-revision'],
      [{ expectedTableRevision: 'data-2' }, 'table-revision-mismatch'],
    ] as const) {
      const item = run(changes).results[0];
      expect(item).toMatchObject({ status: 'unresolved', reason });
      expect(item).not.toHaveProperty('cycleWitness');
    }
    const { table: _table, ...withoutTable } = base;
    expect(checkBrowserFallbackRecursion(withoutTable).results[0]).toMatchObject({
      status: 'unresolved',
      reason: 'missing-table',
    });
    expect(run({ expectedTableRevision: 'data-2' }).provenance.tableRevisionMatches).toBe(false);
  });

  it('handles a deep chain and shared subgraphs without enumerating routes', () => {
    const features = Array.from({ length: 500 }, (_, index) => 'f' + index);
    const edges = features.flatMap((id, index) =>
      features.slice(index + 1, index + 3).map((next) => edge(id, next)),
    );
    const result = run({
      usages: [usage('f0')],
      edges: [...edges, edge('f499', 'f499')],
      table: table(...features.map((id) => row(id))),
    });
    expect(result.results[0]).toMatchObject({ status: 'cycle', cycleWitness: ['f499', 'f499'] });
  });

  it('rejects malformed, sparse and oversized declarations before reporting findings', () => {
    for (const changes of [
      { edges: [edge('bad id', 'b')] },
      { edges: [edge('a', '')] },
      { edges: new Array(1) },
      { edges: Array(1001).fill(edge('a', 'a')) },
      { edges: Array(501).fill(edge('a', 'a')), targets: Array(20).fill(target) },
      { expectedTableRevision: 'bad pin' },
      { usages: [{ feature: 'a', source: { ...source, path: '../app.css' } }] },
      { targets: new Array(1) },
    ])
      expect(() => run(changes)).toThrow('invalid normalized input');
  });
});
