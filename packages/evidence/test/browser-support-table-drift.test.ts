import { describe, expect, it } from 'vitest';
import {
  compareBrowserSupportTables,
  BROWSER_SUPPORT_TABLE_DRIFT_VERSION,
} from '../src/browser-support-table-drift.js';

const source = { repository: 'repo', revision: 'abc', path: 'src/app.ts', line: 12 };
const usage = { feature: 'css.grid', source };
const targets = [
  { browser: 'alpha', version: '1' },
  { browser: 'beta', version: '2' },
];
const before = {
  revision: 'data-old',
  entries: [
    { feature: 'css.grid', ...targets[0]!, support: 'supported' as const },
    { feature: 'css.grid', ...targets[1]!, support: 'supported' as const },
  ],
};
const after = {
  revision: 'data-new',
  entries: [
    { feature: 'css.grid', ...targets[0]!, support: 'unsupported' as const },
    {
      feature: 'css.grid',
      ...targets[1]!,
      support: 'supported' as const,
      flags: ['prefix-required'],
    },
  ],
};
const run = (value: unknown) => compareBrowserSupportTables(value as never);

describe('offline browser support table drift', () => {
  it('compares identical uses and exact targets, preserving revisions, locations and drift kinds', () => {
    const result = run({ usages: [usage], targets, before, after });
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_SUPPORT_TABLE_DRIFT_VERSION,
      checkVersion: '1.0.0',
      beforeTableRevision: 'data-old',
      afterTableRevision: 'data-new',
      evidenceLevel: 'static_tool',
    });
    expect(result.changes).toEqual([
      {
        feature: 'css.grid',
        source,
        target: targets[0],
        before: { status: 'supported', reason: 'table-supported', flags: [] },
        after: { status: 'unsupported', reason: 'table-unsupported', flags: [] },
        kind: 'supported-to-unsupported',
      },
      {
        feature: 'css.grid',
        source,
        target: targets[1],
        before: { status: 'supported', reason: 'table-supported', flags: [] },
        after: { status: 'partial', reason: 'support-flags', flags: ['prefix-required'] },
        kind: 'supported-to-partial',
      },
    ]);
  });

  it('distinguishes newly flagged entries from missing records and handles missing data on either side', () => {
    const oldTable = { revision: 'old', entries: [before.entries[0]!] };
    const newTable = { revision: 'new', entries: [] };
    const result = run({
      usages: [usage],
      targets: [targets[0]],
      before: oldTable,
      after: newTable,
    });
    expect(result.changes[0]).toMatchObject({
      before: { status: 'supported', reason: 'table-supported' },
      after: { status: 'unknown', reason: 'missing-entry' },
      kind: 'missing-after-entry',
    });
    const reverse = run({
      usages: [usage],
      targets: [targets[0]],
      before: newTable,
      after: oldTable,
    });
    expect(reverse.changes[0]).toMatchObject({
      before: { status: 'unknown', reason: 'missing-entry' },
      after: { status: 'supported', reason: 'table-supported' },
      kind: 'record-added-after',
    });
    const noBefore = run({ usages: [usage], targets: [targets[0]], after: oldTable });
    expect(noBefore.changes[0]).toMatchObject({
      before: { status: 'unknown', reason: 'missing-table' },
      after: { status: 'supported' },
      kind: 'data-unavailable',
    });
  });

  it('keeps identical text versions distinct across browsers and retains use locations', () => {
    const sameVersionTargets = [
      { browser: 'alpha', version: 'current' },
      { browser: 'beta', version: 'current' },
    ];
    const table = {
      revision: 'v1',
      entries: [
        { feature: 'css.grid', ...sameVersionTargets[0]!, support: 'supported' as const },
        { feature: 'css.grid', ...sameVersionTargets[1]!, support: 'unsupported' as const },
      ],
    };
    const result = run({
      usages: [usage, { ...usage, source: { ...source, line: 29 } }],
      targets: sameVersionTargets,
      before: table,
      after: table,
    });
    expect(result.changes).toHaveLength(4);
    expect(
      result.changes.map((entry) => [entry.target?.browser, entry.source.line, entry.kind]),
    ).toEqual([
      ['alpha', 12, 'unchanged'],
      ['beta', 12, 'unchanged'],
      ['alpha', 29, 'unchanged'],
      ['beta', 29, 'unchanged'],
    ]);
  });

  it('is independent of table entry order and keeps partial coverage stable', () => {
    const partial = {
      revision: 'r',
      entries: [
        { feature: 'css.grid', ...targets[0]!, support: 'partial' as const },
        { feature: 'css.grid', ...targets[1]!, support: 'supported' as const },
      ],
    };
    const reordered = { ...partial, entries: [...partial.entries].reverse() };
    const first = run({ usages: [usage], targets, before: partial, after: partial });
    const second = run({ usages: [usage], targets, before: reordered, after: reordered });
    expect(second).toEqual(first);
    expect(first.changes.map((entry) => entry.kind)).toEqual(['unchanged', 'unchanged']);
    expect(first.changes[0]?.before).toMatchObject({ status: 'partial', reason: 'table-partial' });
  });

  it('rejects excessive or malformed top-level inputs', () => {
    expect(() => run({ usages: Array(1001).fill(usage), targets, before, after })).toThrow(
      'invalid normalized input',
    );
    expect(() => run({ usages: [usage], targets, before, after, extra: 'ignored?' })).toThrow(
      'invalid normalized input',
    );
  });
});
