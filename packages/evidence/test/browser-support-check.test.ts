import { describe, expect, it } from 'vitest';
import {
  checkBrowserSupport,
  BROWSER_SUPPORT_CHECK_VERSION,
} from '../src/browser-support-check.js';

const source = { repository: 'repo', revision: 'abc', path: 'src/app.ts', line: 12 };
const usage = { feature: 'css.grid', source };
const targets = [
  { browser: 'alpha', version: '1.0' },
  { browser: 'beta', version: '2' },
  { browser: 'gamma', version: '3' },
  { browser: 'delta', version: '4' },
];
const table = {
  revision: 'data-1',
  entries: [
    { feature: 'css.grid', ...targets[0]!, support: 'supported' },
    { feature: 'css.grid', ...targets[1]!, support: 'unsupported' },
    { feature: 'css.grid', ...targets[2]!, support: 'partial' },
  ],
};
const run = (value: unknown) => checkBrowserSupport(value as never);

describe('offline browser support checks', () => {
  it('preserves valid relative paths and rejects unsafe paths', () => {
    for (const path of [
      'src/components/My Component.tsx',
      'src/@app/index.ts',
      'src/日本語/é.ts',
      `src/${'a'.repeat(508)}`,
    ]) {
      const result = run({
        usages: [{ ...usage, source: { ...source, path } }],
        targets: [targets[0]],
        table,
      });
      expect(result.diagnostics[0]).toMatchObject({
        source: { ...source, path },
        status: 'supported',
      });
    }
    for (const path of [
      '',
      '/src/app.ts',
      'C:/src/app.ts',
      'C:\\src\\app.ts',
      'src/../app.ts',
      '../app.ts',
      'src/..',
      'src\\..\\app.ts',
      'src/line\nfeed.ts',
      'src/\u007f.ts',
      'src/\u0085.ts',
      `src/${'a'.repeat(509)}`,
    ]) {
      expect(() =>
        run({ usages: [{ ...usage, source: { ...source, path } }], targets, table }),
      ).toThrow('invalid normalized input');
    }
  });
  it('joins every use and exact target with distinct reasons and preserves locations', () => {
    const input = {
      usages: [usage, { ...usage, source: { ...source, line: 20 } }],
      targets,
      table,
    };
    const before = structuredClone(input);
    const result = run(input);
    expect(result.diagnostics.map((d) => [d.status, d.reason])).toEqual([
      ['supported', 'table-supported'],
      ['unsupported', 'table-unsupported'],
      ['partial', 'table-partial'],
      ['unknown', 'missing-entry'],
      ['supported', 'table-supported'],
      ['unsupported', 'table-unsupported'],
      ['partial', 'table-partial'],
      ['unknown', 'missing-entry'],
    ]);
    expect(result.diagnostics[4]).toMatchObject({
      source: { ...source, line: 20 },
      target: targets[0],
      feature: 'css.grid',
    });
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: 'data-1',
      evidenceLevel: 'static_tool',
    });
    expect(run(input)).toEqual(result);
    expect(input).toEqual(before);
  });
  it('does not coerce version strings or infer absent data and targets', () => {
    expect(
      run({ usages: [usage], targets: [{ browser: 'alpha', version: '1' }], table }).diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-entry' });
    expect(run({ usages: [usage], targets: [], table }).diagnostics[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-targets',
      target: null,
    });
    expect(
      run({ usages: [usage], targets, table: undefined }).diagnostics.every(
        (d) => d.reason === 'missing-table',
      ),
    ).toBe(true);
    expect(
      run({ usages: [usage], targets, table: { entries: table.entries } }).diagnostics.every(
        (d) => d.reason === 'missing-table-revision',
      ),
    ).toBe(true);
  });
  it('preserves partial support flags and handles unknown and conflicting records conservatively', () => {
    const flagged = {
      feature: 'css.grid',
      ...targets[0]!,
      support: 'supported',
      flags: ['prefix-required'],
    };
    const result = run({
      usages: [usage],
      targets: [targets[0]],
      table: { revision: 'r', entries: [flagged] },
    });
    expect(result.diagnostics[0]).toMatchObject({
      status: 'partial',
      reason: 'support-flags',
      flags: ['prefix-required'],
    });
    expect(
      run({
        usages: [usage],
        targets: [targets[0]],
        table: { revision: 'r', entries: [flagged, { ...flagged, support: 'unsupported' }] },
      }).diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'conflicting-entries' });
    expect(
      run({
        usages: [usage],
        targets: [targets[0]],
        table: { revision: 'r', entries: [{ ...flagged, support: 'unknown', flags: [] }] },
      }).diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'table-unknown' });
  });
  it('rejects malformed, sparse and excessive inputs without echoing extra fields', () => {
    for (const input of [
      { usages: [usage], targets: [{ browser: 'a', version: 1 }], table },
      {
        usages: [usage],
        targets,
        table: { revision: 'r', entries: [{ ...table.entries[0], support: 'yes' }] },
      },
      { usages: new Array(1), targets, table },
      { usages: Array(1001).fill(usage), targets, table },
      { usages: [usage], targets: Array(1001).fill(targets[0]), table },
      {
        usages: [usage],
        targets,
        table: { revision: 'r', entries: Array(1001).fill(table.entries[0]) },
      },
      { usages: [{ ...usage, source: { ...source, path: '../private' } }], targets, table },
    ])
      expect(() => run(input)).toThrow('invalid normalized input');
    expect(
      JSON.stringify(
        run({
          usages: [{ ...usage, source: { ...source, extra: 'private message' } }],
          targets: [targets[0]],
          table,
        }),
      ),
    ).not.toContain('private message');
  });
});
