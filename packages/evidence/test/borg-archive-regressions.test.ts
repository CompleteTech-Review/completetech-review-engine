import { describe, expect, it } from 'vitest';
import { compareBorgArchiveRegressions } from '../src/borg-archive-regressions.js';

const requirement = (minimumRetainedCount = 2) => ({
  repository: 'repo-a',
  series: 'daily',
  archiveSelector: 'daily-*',
  interval: 'day' as const,
  minimumRetainedCount,
});

const job = (
  retainedCount: number,
  line: number,
  archiveSelector = 'daily-*',
  selectorKind: 'exact' | 'pattern' | 'unknown' = 'exact',
) => ({
  repository: 'repo-a',
  series: 'daily',
  archiveSelector,
  selectorKind,
  interval: 'day' as const,
  retainedCount,
  source: { file: 'borgmatic.yaml', line },
});

const compare = (
  headJobs: ReturnType<typeof job>[],
  options: {
    minimum?: number;
    headComplete?: boolean;
    previousJobs?: ReturnType<typeof job>[];
  } = {},
) =>
  compareBorgArchiveRegressions({
    requiredSeries: [requirement(options.minimum)],
    previous: { inventoryComplete: true, jobs: options.previousJobs ?? [job(3, 10)] },
    head: { inventoryComplete: options.headComplete ?? true, jobs: headJobs },
  });

describe('compareBorgArchiveRegressions', () => {
  it('reports a retained count falling below the explicit minimum with both locations', () => {
    const report = compare([job(1, 22)]);
    expect(report.regressions[0]).toMatchObject({
      repository: 'repo-a',
      series: 'daily',
      archiveSelector: 'daily-*',
      interval: 'day',
      previousStatus: 'covered',
      headStatus: 'insufficient',
      previousRetainedCount: 3,
      headRetainedCount: 1,
      minimumRetainedCount: 2,
      previousSources: [{ file: 'borgmatic.yaml', line: 10 }],
      headSources: [{ file: 'borgmatic.yaml', line: 22 }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports absent only when the complete head has no matching scope', () => {
    expect(compare([]).regressions[0]?.headStatus).toBe('absent');
    const incomplete = compare([], { headComplete: false });
    expect(incomplete.regressions).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      'Head inventory is incomplete; absence and regression conclusions are suppressed.',
    ]);
  });

  it('keeps a changed pattern selector in the uncertain selector set', () => {
    const report = compare([job(4, 30, 'daily-.*', 'pattern')]);
    expect(report.regressions).toMatchObject([
      { archiveSelector: 'daily-*', headStatus: 'absent' },
    ]);
    expect(report.uncertainSelectors[0]).toMatchObject({
      repository: 'repo-a',
      series: 'daily',
      interval: 'day',
      requiredSelector: 'daily-*',
      previousSources: [{ file: 'borgmatic.yaml', line: 10 }],
      headAssessments: [
        { archiveSelector: 'daily-.*', sources: [{ file: 'borgmatic.yaml', line: 30 }] },
      ],
      reason: 'selector-changed-or-unsupported',
      evidenceLevel: 'model_inferred',
    });
  });

  it.each(['pattern', 'unknown'] as const)(
    'keeps an unchanged selector that becomes unsupported as %s in the uncertain set',
    (selectorKind) => {
      const report = compare([job(1, 22, 'daily-*', selectorKind)]);

      expect(report.regressions).toEqual([]);
      expect(report.uncertainSelectors).toMatchObject([
        {
          requiredSelector: 'daily-*',
          headAssessments: [
            {
              archiveSelector: 'daily-*',
              sources: [{ file: 'borgmatic.yaml', line: 22 }],
              uncertaintyReasons: ['unsupported-selector'],
            },
          ],
        },
      ]);
    },
  );

  it('does not report an unrelated unsupported selector when exact coverage remains covered', () => {
    const report = compare([job(3, 22), job(4, 30, 'other-*', 'pattern')]);

    expect(report.regressions).toEqual([]);
    expect(report.headCoverage.assessments[0]?.status).toBe('covered');
    expect(report.uncertainSelectors).toEqual([]);
  });

  it('reports an exact-scope count loss alongside a changed selector uncertainty', () => {
    const report = compare([job(1, 22), job(4, 30, 'daily-.*', 'pattern')]);

    expect(report.regressions).toMatchObject([
      {
        archiveSelector: 'daily-*',
        headStatus: 'insufficient',
        previousRetainedCount: 3,
        headRetainedCount: 1,
        minimumRetainedCount: 2,
      },
    ]);
    expect(report.uncertainSelectors).toMatchObject([
      {
        requiredSelector: 'daily-*',
        headAssessments: [{ archiveSelector: 'daily-.*' }],
      },
    ]);
  });

  it('does not call loss of one interval a regression when another interval remains', () => {
    const report = compareBorgArchiveRegressions({
      requiredSeries: [requirement(), { ...requirement(), interval: 'week' }],
      previous: {
        inventoryComplete: true,
        jobs: [job(3, 10), { ...job(3, 11), interval: 'week' }],
      },
      head: { inventoryComplete: true, jobs: [{ ...job(3, 31), interval: 'week' }] },
    });
    expect(report.regressions).toHaveLength(1);
    expect(report.regressions[0]).toMatchObject({ interval: 'day', headStatus: 'absent' });
    expect(report.headCoverage.assessments.find((item) => item.interval === 'week')?.status).toBe(
      'covered',
    );
  });

  it('leaves conflicting head counts uncertain', () => {
    const report = compare([job(2, 20), job(4, 21)]);
    expect(report.regressions).toEqual([]);
    expect(report.headCoverage.assessments[0]?.uncertaintyReasons).toContain(
      'conflicting-job-observations',
    );
  });

  it('uses the same explicit minimum for both revisions', () => {
    const report = compare([job(2, 20)], { minimum: 3, previousJobs: [job(3, 10)] });
    expect(report.regressions[0]).toMatchObject({
      previousRetainedCount: 3,
      headRetainedCount: 2,
      minimumRetainedCount: 3,
    });
  });
});
