import { describe, expect, it } from 'vitest';
import { findBrowserTargetExpansion } from '../src/browser-target-expansion.js';

const source = { repository: 'repo', revision: 'rev', path: 'src/app.css', line: 17 };
const usage = { feature: 'css.grid', source };
const target = { browser: 'alpha', version: '2' };
const table = {
  revision: 'compat-1',
  entries: [
    { feature: 'css.grid', ...target, support: 'unsupported' as const },
    { feature: 'css.layout', ...target, support: 'partial' as const },
  ],
};

const run = (value: unknown) => findBrowserTargetExpansion(value as never);

describe('browser target expansion', () => {
  it('reports unsupported uses on a newly added older version with source coordinates', () => {
    const result = run({
      usages: [usage],
      usageInventoryComplete: true,
      beforeTargets: [{ browser: 'alpha', version: '3' }],
      afterTargets: [{ browser: 'alpha', version: '3' }, target],
      table,
    });

    expect(result.newlyUnsupported).toEqual([
      {
        feature: 'css.grid',
        source,
        target,
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
      },
    ]);
  });

  it('ignores removed targets and reordering or duplicates of existing tuples', () => {
    const result = run({
      usages: [usage],
      usageInventoryComplete: true,
      beforeTargets: [target, { browser: 'beta', version: '1' }],
      afterTargets: [{ browser: 'beta', version: '1' }, target, target],
      table,
    });

    expect(result.newlyUnsupported).toEqual([]);
    expect(result.partial).toEqual([]);
    expect(result.unknown).toEqual([]);
    expect(result.newTargets).toEqual([]);
  });

  it('keeps partial support and absent support data distinct from incompatibility', () => {
    const result = run({
      usages: [
        usage,
        { ...usage, feature: 'css.layout', source: { ...source, line: 22 } },
        { ...usage, feature: 'css.subgrid', source: { ...source, line: 31 } },
      ],
      usageInventoryComplete: true,
      beforeTargets: [],
      afterTargets: [target],
      table,
    });

    expect(result.newlyUnsupported).toMatchObject([
      { feature: 'css.grid', status: 'unsupported', reason: 'table-unsupported' },
    ]);
    expect(result.partial).toMatchObject([
      {
        feature: 'css.layout',
        source: { line: 22 },
        target,
        status: 'partial',
        reason: 'table-partial',
      },
    ]);
    expect(result.unknown).toMatchObject([
      {
        feature: 'css.subgrid',
        source: { line: 31 },
        target,
        status: 'unknown',
        reason: 'missing-entry',
      },
    ]);

    const withoutTable = run({
      usages: [usage],
      usageInventoryComplete: true,
      beforeTargets: [],
      afterTargets: [target],
    });
    expect(withoutTable.newlyUnsupported).toEqual([]);
    expect(withoutTable.unknown).toMatchObject([
      { feature: 'css.grid', status: 'unknown', reason: 'missing-table' },
    ]);
  });

  it('requires a complete inventory and rejects malformed or excessive input', () => {
    expect(() =>
      run({
        usages: [usage],
        usageInventoryComplete: false,
        beforeTargets: [],
        afterTargets: [target],
        table,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        usages: [usage],
        usageInventoryComplete: true,
        beforeTargets: [],
        afterTargets: [{ browser: 'alpha', version: 1 }],
        table,
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        usages: Array(1001).fill(usage),
        usageInventoryComplete: true,
        beforeTargets: [],
        afterTargets: [target],
        table,
      }),
    ).toThrow('invalid normalized input');
  });
});
