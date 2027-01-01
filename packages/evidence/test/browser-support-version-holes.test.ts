import { describe, expect, it } from 'vitest';
import { BROWSER_SUPPORT_CHECK_VERSION, type SupportEntry } from '../src/browser-support-check.js';
import {
  BROWSER_SUPPORT_VERSION_HOLES_VERSION,
  findBrowserSupportVersionHoles,
  type BrowserSupportVersionHolesInput,
} from '../src/browser-support-version-holes.js';

const source = { repository: 'repo', revision: 'head', path: 'src/card.ts', line: 8 };
const usage = { feature: 'css.grid', source };
const browser = 'alpha';
const versions = ['old', 'TP', '10', '2', '2.0', 'beta'];

function rows(order: readonly string[], losses: readonly string[] = []): SupportEntry[] {
  return order.map((version) => ({
    browser,
    version,
    feature: usage.feature,
    support: losses.includes(version) ? 'unsupported' : 'supported',
  }));
}

function fixture(after = rows(versions, ['TP']), before = rows(versions)) {
  return {
    usages: [usage],
    families: [{ browser, versions }],
    before: { table: { revision: 'data-1', entries: before } },
    after: { table: { revision: 'data-2', entries: after } },
  } satisfies BrowserSupportVersionHolesInput;
}

const find = findBrowserSupportVersionHoles;

describe('offline browser support version holes', () => {
  it('reports disjoint maximal runs in declared order even when both endpoints pass', () => {
    const input = fixture(rows(versions, ['TP', '10', '2.0']));
    const original = structuredClone(input);
    const result = find(input);
    expect(result).toEqual({
      newHoles: [
        { ...usage, browser, leftVersion: 'old', versions: ['TP', '10'], rightVersion: '2' },
        { ...usage, browser, leftVersion: '2', versions: ['2.0'], rightVersion: 'beta' },
      ],
      unresolved: [],
      provenance: {
        validatorVersion: BROWSER_SUPPORT_VERSION_HOLES_VERSION,
        checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
        evidenceLevel: 'static_tool',
        beforeTableRevision: 'data-1',
        afterTableRevision: 'data-2',
      },
    });
    expect(input).toEqual(original);
    input.before.table.entries.reverse();
    input.after.table.entries.reverse();
    input.after.table.entries.push({ ...input.after.table.entries[0]!, flags: [] });
    expect(find(input)).toEqual(result);
  });

  it('uses only the supplied sequence to determine adjacency', () => {
    const input = fixture();
    expect(find(input).newHoles).toHaveLength(1);
    expect(
      find({ ...input, families: [{ browser, versions: ['old', '10', 'TP'] }] }).newHoles,
    ).toEqual([]);
  });

  it('excludes losses at either edge, unchanged holes, recoveries and extensions of old gaps', () => {
    const before = rows(versions, ['TP', '2.0']);
    for (const losses of [['old'], ['beta'], ['TP', '2.0'], [], ['TP', '10']]) {
      expect(find(fixture(rows(versions, losses), before)).newHoles).toEqual([]);
    }
    expect(find(fixture(rows(versions, ['TP', '2']), before)).newHoles).toEqual([
      { ...usage, browser, leftVersion: '10', versions: ['2'], rightVersion: '2.0' },
    ]);
  });

  it('keeps each source occurrence and isolates features and families sharing version names', () => {
    const input = fixture();
    const other = { ...usage, source: { ...source, line: 21 } };
    const unchanged = rows(versions).map((entry) => ({ ...entry, feature: 'css.flex' }));
    const second = rows(['old', 'TP'], ['old']).map((entry) => ({ ...entry, browser: 'second' }));
    input.before.table.entries.push(
      ...unchanged,
      ...second.map((entry) => ({ ...entry, support: 'supported' as const })),
    );
    input.after.table.entries.push(...unchanged, ...second);
    const result = find({
      ...input,
      usages: [usage, other, { feature: 'css.flex', source }],
      families: [...input.families, { browser: 'second', versions: ['old', 'TP'] }],
    });
    expect(result.newHoles).toEqual(
      [usage, other].map((item) => ({
        ...item,
        browser,
        leftVersion: 'old',
        versions: ['TP'],
        rightVersion: '10',
      })),
    );
  });

  it('preserves side, reason and canonical flags without bridging uncertain rows', () => {
    const after = rows(versions, ['TP', '10', '2.0']);
    after[0] = { ...after[0]!, support: 'partial' };
    after[1] = { ...after[1]!, flags: ['prefixed'] };
    after[3] = { ...after[3]!, flags: ['z', 'a', 'z'] };
    after.push({ ...after[4]!, support: 'supported' });
    after[5] = { ...after[5]!, support: 'unknown' };
    const input = fixture(after, rows(versions.slice(1)));
    const result = find(input);
    expect(result.newHoles).toEqual([]);
    expect(result.unresolved.map((d) => [d.side, d.target?.version, d.reason, d.flags])).toEqual([
      ['before', 'old', 'missing-entry', []],
      ['after', 'old', 'table-partial', []],
      ['after', 'TP', 'table-unsupported', ['prefixed']],
      ['after', '2', 'support-flags', ['a', 'z']],
      ['after', '2.0', 'conflicting-entries', []],
      ['after', 'beta', 'table-unknown', []],
    ]);
    expect(result.unresolved[0]).toMatchObject(usage);
    after.reverse();
    expect(find(input)).toEqual(result);
  });

  it('requires definite prior support, an unflagged loss and immediate supported neighbors', () => {
    for (const change of [
      { support: 'unknown' },
      { support: 'partial' },
      { flags: ['gated'] },
    ] as const) {
      for (const [side, index] of [
        ['before', 1],
        ['after', 0],
        ['after', 1],
        ['after', 2],
      ] as const) {
        const input = fixture();
        const entries = input[side].table.entries;
        entries[index] = { ...entries[index]!, ...change };
        expect(find(input).newHoles).toEqual([]);
        expect(find(input).unresolved).toHaveLength(1);
      }
    }
    const missing = fixture(
      rows(versions, ['TP', '2.0']).filter((entry) => entry.version !== '10'),
    );
    expect(find(missing).newHoles.map((hole) => hole.versions)).toEqual([['2.0']]);
  });

  it('never counts a missing or contradictory interior row as a confirmed change', () => {
    for (const side of ['before', 'after'] as const) {
      const input = fixture();
      const entries = input[side].table.entries;
      const [removed] = entries.splice(1, 1);
      expect(find(input).newHoles).toEqual([]);
      expect(find(input).unresolved).toMatchObject([{ side, reason: 'missing-entry' }]);
      entries.push(removed!, { ...removed!, flags: ['experimental'] });
      expect(find(input).newHoles).toEqual([]);
      expect(find(input).unresolved).toMatchObject([{ side, reason: 'conflicting-entries' }]);
    }
  });

  it('cannot establish a transition with missing or mismatched table pins', () => {
    const input = fixture();
    for (const [before, reason] of [
      [{}, 'missing-table'],
      [{ table: { entries: rows(versions) } }, 'missing-table-revision'],
      [{ ...input.before, expectedTableRevision: 'other' }, 'table-revision-mismatch'],
    ] as const) {
      const result = find({ ...input, before });
      expect(result.newHoles).toEqual([]);
      expect(result.unresolved).toHaveLength(versions.length);
      expect(result.unresolved.every((d) => d.side === 'before' && d.reason === reason)).toBe(true);
    }
    expect(
      find({ ...input, after: { ...input.after, expectedTableRevision: 'data-2' } }).newHoles,
    ).toHaveLength(1);
    const mismatched = find({
      ...input,
      after: { ...input.after, expectedTableRevision: 'other' },
    });
    expect(mismatched.newHoles).toEqual([]);
    expect(mismatched.unresolved[1]).toMatchObject({
      side: 'after',
      status: 'unknown',
      reason: 'table-revision-mismatch',
    });
    input.after.table.revision = input.before.table.revision;
    expect(find(input).newHoles).toEqual([]);
    expect(find(input).unresolved).toContainEqual(
      expect.objectContaining({ reason: 'conflicting-entries' }),
    );
  });

  it('does not leak extra fields or invent targets for an empty inventory', () => {
    const input = fixture();
    const extra = { ...source, extra: 'discard' };
    const result = find({ ...input, usages: [{ ...usage, source: extra }] });
    expect(result.newHoles[0]?.source).toEqual(source);
    expect(find({ ...input, usages: [] }).newHoles).toEqual([]);
    expect(find({ ...input, families: [] }).unresolved).toMatchObject([
      { side: 'before', reason: 'missing-targets', target: null },
      { side: 'after', reason: 'missing-targets', target: null },
    ]);
  });

  it('rejects duplicate identities, sparse or malformed inputs and excessive work', () => {
    const input = fixture();
    const many = Array.from({ length: 1000 }, (_, i) => `v${i}`);
    const families = [{ browser, versions: many }];
    expect(find({ ...input, families, usages: Array(10).fill(usage) }).unresolved).toHaveLength(
      2 * 10_000,
    );
    for (const invalid of [
      null,
      { families: [...input.families, { browser, versions: ['other'] }] },
      { families: [{ browser, versions: ['1', '2', '1'] }] },
      { families: new Array(1) },
      { families: [{ browser, versions: new Array(1) }] },
      { families: [{ browser, versions: [] }] },
      { families: [{ browser, versions: [1] }] },
      { families: [{ browser, versions: ['a'.repeat(129)] }] },
      { families: [...families, { browser: 'second', versions: ['1'] }] },
      { families, usages: Array(11).fill(usage) },
      { usages: Array(1001).fill(usage) },
      { usages: [{ ...usage, source: { ...source, path: '../bad' } }] },
      { usages: new Array(1) },
      { before: null },
      { after: { table: { entries: [{ ...rows(versions)[0], flags: Array(33).fill('gate') }] } } },
      { before: { expectedTableRevision: 'bad pin' } },
      { after: { table: { entries: new Array(1) } } },
      { after: { table: { entries: Array(1001).fill(rows(versions)[0]) } } },
    ]) {
      const value = invalid === null ? null : { ...input, ...invalid };
      expect(() => find(value as BrowserSupportVersionHolesInput)).toThrow(
        'invalid normalized input',
      );
    }
  });
});
