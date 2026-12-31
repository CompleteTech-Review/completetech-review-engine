import { describe, expect, it } from 'vitest';
import { checkBrowserFallbackGuardFit } from '../src/browser-fallback-guard-fit.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'head',
  path,
  line,
});
const alpha1 = { browser: 'alpha', version: '1' };
const alpha2 = { browser: 'alpha', version: '2' };
const beta1 = { browser: 'beta', version: '1' };
const table = {
  revision: 'support-7',
  entries: [
    { feature: 'css.primary', ...alpha1, support: 'unsupported' as const },
    { feature: 'css.primary', ...alpha2, support: 'supported' as const },
    { feature: 'css.primary', ...beta1, support: 'supported' as const },
    { feature: 'css.alt', ...alpha1, support: 'supported' as const },
    { feature: 'css.alt', ...alpha2, support: 'supported' as const },
    { feature: 'css.alt', ...beta1, support: 'unsupported' as const },
    { feature: 'css.base', ...alpha1, support: 'supported' as const },
    { feature: 'css.extra', ...alpha1, support: 'unsupported' as const },
    { feature: 'css.partial', ...alpha1, support: 'partial' as const },
  ],
};
const usages = [
  {
    id: 'usage-a',
    feature: 'css.primary',
    source: source('src/main.css', 8),
    fallbackPaths: [
      { id: 'alternate', requirements: [{ feature: 'css.alt', source: source('src/alt.css', 4) }] },
      {
        id: 'composite',
        requirements: [
          { feature: 'css.base', source: source('src/fallback.css', 1) },
          { feature: 'css.extra', source: source('src/fallback.css', 2) },
        ],
      },
      {
        id: 'partial',
        requirements: [{ feature: 'css.partial', source: source('src/partial.css', 3) }],
      },
    ],
  },
];
const choice = (target: typeof alpha1, branchId: string, revision = 'support-7') => ({
  usageId: 'usage-a',
  target,
  branchId,
  tableRevision: revision,
});
const run = (value: unknown) => checkBrowserFallbackGuardFit(value as never);

describe('browser fallback guard fit', () => {
  it('flags an inverted selected fallback and reports a separately supported alternative', () => {
    const result = run({
      usages,
      targets: [alpha1],
      table,
      tableRevision: 'support-7',
      selections: [choice(alpha1, 'composite')],
    });
    expect(result.usages[0]?.selections[0]).toMatchObject({
      branchId: 'composite',
      status: 'incompatible',
      supportedAlternatives: [{ branchId: 'alternate', status: 'supported' }],
    });
  });

  it('accepts the supported primary branch for one exact target', () => {
    const result = run({
      usages,
      targets: [alpha2],
      table,
      tableRevision: 'support-7',
      selections: [choice(alpha2, 'primary')],
    });
    expect(result.usages[0]?.selections[0]).toMatchObject({
      branchId: 'primary',
      status: 'supported',
    });
  });

  it('keeps partial evidence unresolved and evaluates a composite branch requirement by requirement', () => {
    const result = run({
      usages,
      targets: [alpha1],
      table,
      tableRevision: 'support-7',
      selections: [choice(alpha1, 'partial')],
    });
    expect(result.usages[0]?.selections[0]).toMatchObject({
      branchId: 'partial',
      status: 'unresolved',
    });

    const composite = run({
      usages,
      targets: [alpha1],
      table,
      tableRevision: 'support-7',
      selections: [choice(alpha1, 'composite')],
    });
    expect(composite.usages[0]?.selections[0]?.diagnostics).toMatchObject([
      { feature: 'css.base', status: 'supported' },
      { feature: 'css.extra', status: 'unsupported' },
    ]);
  });

  it('keeps two browser versions separate', () => {
    const result = run({
      usages,
      targets: [alpha1, alpha2],
      table,
      tableRevision: 'support-7',
      selections: [choice(alpha1, 'primary'), choice(alpha2, 'primary')],
    });
    expect(result.usages[0]?.selections.map(({ target, status }) => ({ target, status }))).toEqual([
      { target: alpha1, status: 'incompatible' },
      { target: alpha2, status: 'supported' },
    ]);
  });

  it('leaves a stale table identity unresolved', () => {
    const result = run({
      usages,
      targets: [alpha1],
      table,
      tableRevision: 'support-8',
      selections: [choice(alpha1, 'primary', 'support-8')],
    });
    expect(result.provenance.tableRevisionMatches).toBe(false);
    expect(result.usages[0]?.selections[0]?.status).toBe('unresolved');
  });

  it('rejects duplicate choices for the same usage and target', () => {
    expect(() =>
      run({
        usages,
        targets: [alpha1],
        table,
        tableRevision: 'support-7',
        selections: [choice(alpha1, 'primary'), choice(alpha1, 'alternate')],
      }),
    ).toThrow('invalid normalized input');
  });
});
