import { describe, expect, it } from 'vitest';
import { checkBrowserSupportTargetMatrix } from '../src/browser-support-target-matrix.js';

const source = (line: number) => ({
  repository: 'repo',
  revision: 'head',
  path: 'src/app.css',
  line,
});
const alpha = { browser: 'alpha', version: '1' };
const beta = { browser: 'beta', version: '2' };
const table = {
  revision: 'support-7',
  entries: [
    { feature: 'css.primary', ...alpha, support: 'unsupported' as const },
    { feature: 'css.primary', ...beta, support: 'unsupported' as const },
    { feature: 'css.base', ...alpha, support: 'supported' as const },
    { feature: 'css.extra', ...alpha, support: 'supported' as const },
    { feature: 'css.base', ...beta, support: 'unsupported' as const },
    { feature: 'css.extra', ...beta, support: 'unsupported' as const },
    { feature: 'css.unknown', ...alpha, support: 'unknown' as const },
    { feature: 'css.unknown', ...beta, support: 'unsupported' as const },
  ],
};
const usage = (line: number) => ({
  feature: 'css.primary',
  source: source(line),
  fallbackPaths: [
    {
      id: `path-${line}`,
      requirements: [
        { feature: 'css.base', source: source(line + 100) },
        { feature: 'css.extra', source: source(line + 101) },
      ],
    },
    {
      id: `also-${line}`,
      requirements: [{ feature: 'css.base', source: source(line + 200) }],
    },
  ],
});

describe('browser support target matrix', () => {
  it('counts one distinct usage per target and recognizes an alternative working on only one', () => {
    const result = checkBrowserSupportTargetMatrix({
      usages: [usage(8)],
      targets: [alpha, beta],
      table,
    });
    expect(result.targets).toMatchObject([
      { target: alpha, incompatibleCount: 0, unresolvedCount: 0, lackingSupportedPath: false },
      { target: beta, incompatibleCount: 1, unresolvedCount: 0, lackingSupportedPath: true },
    ]);
    expect(result.targets[1]?.incompatibleUsages[0]).toMatchObject({
      feature: 'css.primary',
      source: source(8),
      status: 'incompatible',
    });
  });

  it('keeps unknown table data unresolved and separate from known incompatibility', () => {
    const result = checkBrowserSupportTargetMatrix({
      usages: [
        {
          feature: 'css.primary',
          source: source(8),
          fallbackPaths: [
            {
              id: 'unknown-path',
              requirements: [{ feature: 'css.unknown', source: source(18) }],
            },
          ],
        },
      ],
      targets: [alpha, beta],
      table,
    });
    expect(result.targets[0]).toMatchObject({ incompatibleCount: 0, unresolvedCount: 1 });
    expect(result.targets[0]?.unresolvedUsages[0]?.unknown).toMatchObject([
      { feature: 'css.unknown', reason: 'table-unknown', target: alpha },
    ]);
    expect(result.targets[1]).toMatchObject({ incompatibleCount: 1, unresolvedCount: 0 });
  });

  it('marks every usage unresolved when the table revision is stale', () => {
    const result = checkBrowserSupportTargetMatrix({
      usages: [usage(8)],
      targets: [alpha],
      table,
      expectedTableRevision: 'support-8',
    });
    expect(result.provenance).toMatchObject({ tableRevisionMatches: false });
    expect(result.targets[0]).toMatchObject({ incompatibleCount: 0, unresolvedCount: 1 });
  });

  it('keeps repeated feature usages at different lines distinct and is order independent', () => {
    const forward = checkBrowserSupportTargetMatrix({
      usages: [usage(8), usage(9)],
      targets: [alpha, beta],
      table,
    });
    const reversed = checkBrowserSupportTargetMatrix({
      usages: [usage(9), usage(8)],
      targets: [beta, alpha],
      table: { ...table, entries: [...table.entries].reverse() },
    });
    expect(forward).toEqual(reversed);
    expect(forward.targets[1]?.incompatibleCount).toBe(2);
    expect(forward.targets[1]?.incompatibleUsages.map((item) => item.source.line)).toEqual([8, 9]);
  });

  it('requires all features on a path while accepting any supported alternative', () => {
    const result = checkBrowserSupportTargetMatrix({ usages: [usage(8)], targets: [alpha], table });
    expect(result.targets[0]).toMatchObject({ lackingSupportedPath: false });
  });
});
