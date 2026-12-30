import { describe, expect, it } from 'vitest';
import { findBrowserFallbackRegressions } from '../src/browser-fallback-regressions.js';

const targetA = { browser: 'alpha', version: '1' };
const targetB = { browser: 'alpha', version: '2' };
const source = (revision: string, line: number) => ({
  repository: 'repo',
  revision,
  path: 'src/app.css',
  line,
});
const usage = (revision: string, line: number, paths: { id: string; feature: string }[]) => ({
  id: 'site-main',
  feature: 'css.primary',
  source: source(revision, line),
  fallbackPaths: paths.map(({ id, feature }) => ({
    id,
    requirements: [{ feature, source: source(revision, line + 1) }],
  })),
});
const table = (
  revision = 'pin-1',
  overrides: Record<string, Record<string, 'supported' | 'unsupported' | 'partial'>> = {},
) => ({
  revision,
  entries: [targetA, targetB].flatMap((target) =>
    Object.entries({
      'css.primary': 'unsupported' as const,
      'css.fallback': 'supported' as const,
      'css.replacement': 'supported' as const,
      'css.lost': 'supported' as const,
      'css.partial': 'partial' as const,
      ...overrides[target.version],
    }).map(([feature, support]) => ({ feature, ...target, support })),
  ),
});
const run = (
  beforePaths: { id: string; feature: string }[],
  afterPaths: { id: string; feature: string }[],
  options: {
    targets?: (typeof targetA)[];
    data?: ReturnType<typeof table>;
    beforeData?: ReturnType<typeof table>;
    expectedTableRevision?: string;
    primaryAfter?: 'unsupported' | 'supported';
  } = {},
) => {
  const targets = options.targets ?? [targetA];
  const data =
    options.data ??
    table(
      undefined,
      options.primaryAfter === 'supported' ? { '1': { 'css.primary': 'supported' } } : {},
    );
  return findBrowserFallbackRegressions({
    before: { usages: [usage('base', 10, beforePaths)] },
    after: { usages: [usage('head', 20, afterPaths)] },
    targets,
    beforeTable: options.beforeData ?? table('pin-1'),
    afterTable: data,
    ...(options.expectedTableRevision === undefined
      ? {}
      : { expectedTableRevision: options.expectedTableRevision }),
  });
};

describe('browser fallback regressions', () => {
  it('reports a lost only viable path with before and after evidence', () => {
    const result = run([{ id: 'fallback-a', feature: 'css.fallback' }], [], {
      data: table('pin-1', { '1': { 'css.lost': 'unsupported' } }),
    });
    expect(result.regressions).toMatchObject([
      {
        usageId: 'site-main',
        pathId: 'fallback-a',
        target: targetA,
        change: 'regression',
        before: [{ feature: 'css.fallback', status: 'supported', source: source('base', 11) }],
        after: [],
        primaryAfter: { feature: 'css.primary', status: 'unsupported' },
        supportedAlternativesAfter: [],
      },
    ]);
  });

  it('preserves a replacement alternative that remains viable', () => {
    const result = run(
      [
        { id: 'fallback-a', feature: 'css.fallback' },
        { id: 'fallback-b', feature: 'css.replacement' },
      ],
      [
        { id: 'fallback-a', feature: 'css.lost' },
        { id: 'fallback-b', feature: 'css.replacement' },
      ],
      { data: table('pin-1', { '1': { 'css.lost': 'unsupported' } }) },
    );
    expect(result.regressions[0]?.supportedAlternativesAfter).toEqual(['fallback-b']);
  });

  it('does not report fallback loss after the primary feature becomes supported', () => {
    const result = run(
      [{ id: 'fallback-a', feature: 'css.fallback' }],
      [{ id: 'fallback-a', feature: 'css.lost' }],
      {
        data: table('pin-1', {
          '1': { 'css.primary': 'supported', 'css.lost': 'unsupported' },
        }),
      },
    );
    expect(result.regressions).toEqual([]);
    expect(result.uncertainPaths).toEqual([]);
  });

  it('evaluates exact browser versions independently', () => {
    const result = run(
      [{ id: 'fallback-a', feature: 'css.fallback' }],
      [{ id: 'fallback-a', feature: 'css.lost' }],
      {
        targets: [targetA, targetB],
        data: table('pin-1', { '1': { 'css.lost': 'unsupported' } }),
      },
    );
    expect(result.regressions.map((entry) => entry.target)).toEqual([targetA]);
  });

  it('classifies a newly uncertain path separately', () => {
    const result = run(
      [{ id: 'fallback-a', feature: 'css.fallback' }],
      [{ id: 'fallback-a', feature: 'css.partial' }],
      {
        data: table('pin-1'),
      },
    );
    expect(result.regressions).toEqual([]);
    expect(result.uncertainPaths).toMatchObject([
      {
        pathId: 'fallback-a',
        change: 'uncertain',
        before: [{ status: 'supported' }],
        after: [{ status: 'partial' }],
      },
    ]);
  });

  it('makes a loss uncertain when the support table revision does not match the pin', () => {
    const result = run(
      [{ id: 'fallback-a', feature: 'css.fallback' }],
      [{ id: 'fallback-a', feature: 'css.lost' }],
      {
        data: table('pin-2', { '1': { 'css.lost': 'unsupported' } }),
        beforeData: table('pin-1'),
        expectedTableRevision: 'pin-1',
      },
    );
    expect(result.regressions).toEqual([]);
    expect(result.uncertainPaths).toMatchObject([{ pathId: 'fallback-a', change: 'uncertain' }]);
    expect(result.provenance).toMatchObject({
      tableRevision: 'pin-2',
      tableRevisionMatches: false,
      evidenceLevel: 'static_tool',
    });
  });

  it('ignores usages and alternatives that were not retained by caller identity', () => {
    const result = findBrowserFallbackRegressions({
      before: { usages: [usage('base', 1, [{ id: 'old', feature: 'css.fallback' }])] },
      after: {
        usages: [
          { ...usage('head', 2, [{ id: 'new', feature: 'css.fallback' }]), id: 'different-site' },
        ],
      },
      targets: [targetA],
      table: table(),
    });
    expect(result.retainedUsageIds).toEqual([]);
    expect(result.regressions).toEqual([]);
    expect(result.uncertainPaths).toEqual([]);
  });
});
