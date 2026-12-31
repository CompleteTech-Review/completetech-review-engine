import { describe, expect, it } from 'vitest';
import { assessBrowserTargetIntersection } from '../src/browser-target-intersection.js';

const source = (line: number) => ({
  repository: 'repo',
  revision: 'head',
  path: 'src/app.ts',
  line,
});
const alpha = { browser: 'alpha', version: '1' };
const beta = { browser: 'beta', version: '2' };
const table = {
  revision: 'support-7',
  entries: [
    { feature: 'feature.one', ...alpha, support: 'supported' as const },
    { feature: 'feature.two', ...alpha, support: 'unsupported' as const },
    { feature: 'feature.alt', ...alpha, support: 'supported' as const },
    { feature: 'feature.one', ...beta, support: 'unsupported' as const },
    { feature: 'feature.two', ...beta, support: 'supported' as const },
    { feature: 'feature.alt', ...beta, support: 'supported' as const },
  ],
};

const run = (value: unknown) => assessBrowserTargetIntersection(value as never);
const flow = (usages: unknown[]) => ({ id: 'checkout', usages });
const usage = (feature: string, line: number, fallbackPaths: unknown[] = []) => ({
  feature,
  source: source(line),
  fallbackPaths,
});

describe('browser target intersection', () => {
  it('finds complementary support without claiming any target supports the complete flow', () => {
    const result = run({
      flows: [flow([usage('feature.one', 1), usage('feature.two', 2)])],
      targets: [alpha, beta],
      table,
    });

    expect(
      result.results.map((item: { target: unknown; status: string }) => [item.target, item.status]),
    ).toEqual([
      [alpha, 'incompatible'],
      [beta, 'incompatible'],
    ]);
    expect(
      result.results.map((item: { blockingUsages: readonly unknown[] }) => item.blockingUsages),
    ).toHaveLength(2);
  });

  it('accepts an entire supported fallback path for a blocked primary on that target', () => {
    const result = run({
      flows: [
        flow([
          usage('feature.two', 4, [{ id: 'alternative', requirements: [usage('feature.alt', 5)] }]),
        ]),
      ],
      targets: [alpha],
      table,
    });

    expect(result.results[0]).toMatchObject({
      target: alpha,
      status: 'supported',
      blockingUsages: [],
    });
  });

  it('retains missing rows as unresolved blockers and honors a mismatched table pin', () => {
    const missing = run({ flows: [flow([usage('feature.missing', 8)])], targets: [alpha], table });
    expect(missing.results[0]).toMatchObject({
      status: 'unresolved',
      blockingUsages: [
        { usageIndex: 0, primary: [{ status: 'unknown', reason: 'missing-entry' }] },
      ],
    });

    const mismatch = run({
      flows: [flow([usage('feature.one', 9)])],
      targets: [alpha],
      table,
      expectedTableRevision: 'support-8',
    });
    expect(mismatch.provenance.tableRevisionMatches).toBe(false);
    expect(mismatch.results[0]).toMatchObject({
      status: 'unresolved',
      blockingUsages: [{ usageIndex: 0 }],
    });
  });

  it('leaves empty flows and absent targets unresolved', () => {
    const matching = run({
      flows: [flow([])],
      targets: [alpha],
      table,
      expectedTableRevision: 'support-7',
    });
    expect(matching.results[0]).toMatchObject({
      target: alpha,
      status: 'unresolved',
      blockingUsages: [],
    });

    const stale = run({
      flows: [flow([])],
      targets: [alpha],
      table,
      expectedTableRevision: 'support-8',
    });
    expect(stale.provenance.tableRevisionMatches).toBe(false);
    expect(stale.results[0]).toMatchObject({
      target: alpha,
      status: 'unresolved',
      blockingUsages: [],
    });

    const absent = run({ flows: [flow([usage('feature.one', 10)])], targets: [], table });
    expect(absent.results[0]).toMatchObject({
      target: null,
      status: 'unresolved',
      blockingUsages: [{ usageIndex: 0 }],
    });
  });

  it('preserves repeated usages as distinct blockers and rejects malformed inputs', () => {
    const repeated = run({
      flows: [flow([usage('feature.two', 11), usage('feature.two', 11)])],
      targets: [alpha],
      table,
    });
    expect(
      repeated.results[0]?.blockingUsages.map((item: { usageIndex: number }) => item.usageIndex),
    ).toEqual([0, 1]);
    expect(() =>
      run({ flows: [], targets: [alpha], table: { revision: 'r', entries: [] } }),
    ).not.toThrow();
    expect(() =>
      run({ flows: [flow([usage('feature.one', 1)])], targets: [{ browser: 'bad' }], table }),
    ).toThrow('invalid normalized input');
  });
});
